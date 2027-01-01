// python-traceback-cut.test.mjs — a cell's traceback past the model's cap (#3038): whole library frames go first, the
// cell's own frames and the error line stay, and a registered value is never divided.
//
// The rule is py-traceback.ts. The pure rows feed `cutTraceback` pieces written here; the last section runs cells through
// the real locked-down worker (python-worker.ts over `dist/pyodide`, self-SKIPS without it) and gives its answers to the
// real python_exec tool, so the frames come from the traceback's own records. Genre: python.
import { test, before, after } from "node:test";
import assert from "node:assert";
import path from "node:path";
import fs from "node:fs";
import os from "node:os";
import { pathToFileURL } from "node:url";
import { cutTraceback, maskedPieces, repiece, LIBRARY_FRAME as LIB, CELL_FRAME as CELL, OTHER_TEXT as OTHER } from "../src/python/py-traceback.ts";
import { maskSpans, scrubAll, scrubClip, registrySubs } from "../src/secret-registry.ts";
import { deepestUserLine } from "../src/python/py-format.ts";
import { buildPythonTool } from "../src/python/python-tool.ts";
import { plainPyOutcome, PLAIN_NOTE } from "../src/sw/sw-python-late.ts";
import { defineTool } from "../src/ml/ml-tool-factories.ts";
import { PY_PACKAGE_LOADS } from "../src/python/python-env.ts";

const CAP = 2000;
const HEAD = [OTHER, "Traceback (most recent call last):\n"];
const lib = (i, pad = 100) => [LIB, `  File "/lib/pkg/mod${i}.py", line ${i}, in f\n    ${"x".repeat(pad)}\n`];
const own = (line = 1, pad = 10) => [CELL, `  File "<python_exec>", line ${line}, in _user\n    ${"y".repeat(pad)}\n`];
const last = (msg) => [OTHER, `ValueError: ${msg}\n`];
/** A traceback as the worker sends it: the text, and its pieces. */
const tb = (...parts) => ({ text: parts.map((p) => p[1]).join(""), pieces: parts.map((p) => [p[1].length, p[0]]) });
const note = (n) => `[… ${n} characters of library frames left out …]\n`;
/** The scrub's cut over these registered values, as sw-scrub.ts `cutSnapshot` builds it. */
function cutOf(subs) {
    const cut = (raw, n, side) => { const m = scrubClip(raw, n, side, [], subs); return side === "head" ? m.to : m.from; };
    cut.spans = (raw) => maskSpans(raw, [], subs);
    return cut;
}
const masked = (text, subs) => scrubAll(text, [], subs).text;
const subsFor = (value, name = "K") => registrySubs([{ name, value }]);

// --- which text is left out, and the note ---

test("exactly the limit is unchanged; one over leaves the library frames out, and the note counts them", () => {
    const fixed = [HEAD, own(), lib(1), lib(2), last("")];
    const room = CAP - tb(...fixed).text.length;
    const at = tb(HEAD, own(), lib(1), lib(2), last("m".repeat(room)));
    assert.equal(at.text.length, CAP);
    assert.equal(cutTraceback(at.text, at.pieces, CAP), at.text);
    const over = tb(HEAD, own(), lib(1), lib(2), last("m".repeat(room + 1)));
    const gone = lib(1)[1].length + lib(2)[1].length;
    assert.equal(cutTraceback(over.text, over.pieces, CAP), HEAD[1] + own()[1] + note(gone) + `ValueError: ${"m".repeat(room + 1)}\n`);
});

test("a run of library frames no longer than its note stays", () => {
    const short = [LIB, '  File "/l.py", line 1\n'];
    assert.ok(short[1].length < note(short[1].length).length);
    const t = tb(HEAD, short, own(), lib(1, 3000), last("boom"));
    assert.equal(cutTraceback(t.text, t.pieces, CAP), HEAD[1] + short[1] + own()[1] + note(lib(1, 3000)[1].length) + "ValueError: boom\n");
});

test("the kept end never starts in the middle of a character", () => {
    for (const pad of ["", "x"]) {
        const text = "\u{1F600}".repeat(2000) + pad;
        const out = cutTraceback(text, undefined, CAP);
        assert.ok(out.length <= CAP);
        const end = out.slice(out.indexOf(" chars]\n") + 8);
        assert.ok((end.charCodeAt(0) & 0xFC00) !== 0xDC00, `pad ${JSON.stringify(pad)}`);
    }
});

test("one note per gap: library frames on both sides of a cell frame make two", () => {
    const t = tb(HEAD, lib(0), own(2), lib(1, 900), lib(2, 900), own(3), lib(3, 400), last("boom"));
    assert.equal(cutTraceback(t.text, t.pieces, CAP),
        HEAD[1] + note(lib(0)[1].length) + own(2)[1] + note(lib(1, 900)[1].length + lib(2, 900)[1].length) + own(3)[1] + note(lib(3, 400)[1].length) + "ValueError: boom\n");
});

test("a 50,000-character message keeps its head and end with today's cut note, the cell's frames whole, and never passes the limit", () => {
    const t = tb(HEAD, own(7), lib(1), [OTHER, `ValueError: start${"m".repeat(50000)}the-end\n`]);
    const out = cutTraceback(t.text, t.pieces, CAP);
    assert.ok(out.length <= CAP, String(out.length));
    assert.ok(out.startsWith(HEAD[1] + own(7)[1] + note(lib(1)[1].length) + "ValueError: start"), out.slice(0, 300));
    assert.match(out, /m… \[first \d+ of 50025 chars\]\nm+the-end\n$/);
});

test("cell frames that leave the message no room: head and end of the whole, the first line and the error line kept", () => {
    const t = tb(HEAD, ...Array.from({ length: 40 }, (_, i) => own(i + 1, 60)), lib(1), last("boom"));
    const out = cutTraceback(t.text, t.pieces, CAP);
    assert.ok(out.length <= CAP, String(out.length));
    assert.ok(out.startsWith(HEAD[1]), out.slice(0, 80));
    assert.match(out, /… \[first \d+ of \d+ chars\]\n/);
    assert.ok(out.endsWith(own(40, 60)[1] + note(lib(1)[1].length) + "ValueError: boom\n"), out.slice(-300));
});

test("a message that spells a cell frame or the note is message text: it moves no frame choice and is shown as written", () => {
    const spelled = `ValueError: File "<python_exec>", line 1\n  File "<python_exec>", line 1, in _user\n${note(5)}end\n`;
    const t = tb(HEAD, own(4), lib(1, 2500), [OTHER, spelled]);
    assert.equal(cutTraceback(t.text, t.pieces, CAP), HEAD[1] + own(4)[1] + note(lib(1, 2500)[1].length) + spelled);
});

// --- pieces that cannot be trusted ---

test("pieces that do not fit the text, or an older sandbox that sends none, give head and end with today's cut note", () => {
    const t = tb(HEAD, own(), lib(1, 3000), last("boom"));
    const n = t.text.length;
    const bad = [undefined, null, "x", [], [[n - 1, OTHER]], [[n + 1, OTHER]], [[n, 3]], [[n, "1"]], [[n]], [[n, OTHER, 0]], [[-1, OTHER], [n + 1, OTHER]], [[n + 1, LIB], [-1, OTHER]], [[0.5, OTHER], [n - 0.5, OTHER]], [[NaN, OTHER]], [null]];
    const plain = cutTraceback(t.text, undefined, CAP);
    assert.ok(plain.length <= CAP && plain.startsWith(HEAD[1]) && plain.endsWith("ValueError: boom\n"), plain);
    assert.match(plain, /… \[first \d+ of \d+ chars\]\n/);
    assert.ok(!plain.includes("library frames"));
    for (const pieces of bad) assert.equal(cutTraceback(t.text, pieces, CAP), plain, JSON.stringify(pieces));
});

// --- registered values ---

const SECRET = "s3cr3t-value-0123456789-abcdefghij";

test("a secret inside a left-out frame goes with it, and the count is the masked length", () => {
    const subs = subsFor(SECRET, "A_RATHER_LONG_SECRET_NAME_OF_X");
    const frame = [LIB, `  File "/lib/a.py", line 1, in f\n    ${SECRET} ${"x".repeat(2500)}\n`];
    const t = tb(HEAD, own(), frame, last("boom"));
    const out = cutTraceback(t.text, t.pieces, CAP, cutOf(subs));
    assert.equal(out, HEAD[1] + own()[1] + note(masked(frame[1], subs).length) + "ValueError: boom\n");
    assert.notEqual(masked(frame[1], subs).length, frame[1].length);
});

test("a secret across the cut is kept whole or dropped whole, and the masked result stays within the limit", () => {
    const subs = subsFor(SECRET);
    for (let pad = 0; pad < 2 * SECRET.length; pad++) {
        const t = tb(HEAD, own(), [OTHER, `ValueError: ${"p".repeat(pad)}${(SECRET + " ").repeat(200)}\n`]);
        for (const pieces of [t.pieces, undefined]) {
            const out = masked(cutTraceback(t.text, pieces, CAP, cutOf(subs)), subs);
            assert.ok(out.length <= CAP, String(out.length));
            const rest = out.replaceAll("[REDACTED:K]", "");
            for (let i = 0; i + 6 <= SECRET.length; i++) assert.ok(!rest.includes(SECRET.slice(i, i + 6)), `pad ${pad}: ${SECRET.slice(i, i + 6)}`);
        }
    }
});

/** The pieces of 6 characters of `value` that `text` still shows. */
const shownOf = (value, text) => Array.from({ length: value.length - 5 }, (_, i) => value.slice(i, i + 6)).filter((f) => text.includes(f));

test("a secret across the start of the kept end is kept whole or dropped whole, at every offset", () => {
    const subs = subsFor(SECRET), length = 5000;
    // Where the plain cut starts its kept end: after the note, up to the text's last character.
    const plain = cutTraceback("a".repeat(length), undefined, CAP);
    const from = length - /chars\]\n(a+)$/.exec(plain)[1].length;
    for (const pieces of [undefined, [[length, OTHER]]]) {
        for (let d = 1; d < SECRET.length; d++) {
            const text = `${"a".repeat(from - d)}${SECRET}`.padEnd(length, "b");
            const out = masked(cutTraceback(text, pieces, CAP, cutOf(subs)), subs);
            assert.deepStrictEqual(shownOf(SECRET, out), [], `d=${d}`);
            assert.ok(out.length <= CAP, String(out.length));
            if (d >= 6 && d <= SECRET.length - 6) assert.notDeepStrictEqual(shownOf(SECRET, masked(cutTraceback(text, pieces, CAP), subs)), [], `d=${d}: control: the plain cut divides it`);
        }
    }
});

test("a secret across the whole left-out middle shows no piece in either kept part", () => {
    // Its mask is long, so the text is still over the limit once masked though the value covers the middle.
    const subs = subsFor(SECRET, "N".repeat(400));
    const mask = masked(SECRET, subs);
    let both = 0;
    for (let head = 300; head < 500; head += 7) {
        for (let end = CAP - mask.length - head + 1; end < 1500; end += 11) {
            const text = "a".repeat(head) + SECRET + "b".repeat(end);
            const out = masked(cutTraceback(text, undefined, CAP, cutOf(subs)), subs);
            assert.deepStrictEqual(shownOf(SECRET, out.replaceAll(mask, "")), [], `head ${head}, end ${end}`);
            assert.ok(out.length <= CAP, `head ${head}, end ${end}: ${out.length}`);
            both++;
        }
    }
    assert.ok(both > 100, String(both));
    // The same with a value longer than the middle, which a cut made without the spans divides at both edges.
    const wide = Array.from({ length: 1200 }, (_, i) => String.fromCharCode(0x4e00 + i)).join("");
    const wideSubs = subsFor(wide, "N".repeat(400));
    const text = "a".repeat(400) + wide + "b".repeat(1300);
    const out = masked(cutTraceback(text, undefined, CAP, cutOf(wideSubs)), wideSubs);
    assert.deepStrictEqual(shownOf(wide, out), []);
    assert.ok(out.length <= CAP, String(out.length));
    const [first, second] = masked(cutTraceback(text, undefined, CAP), wideSubs).split("chars]\n");
    assert.ok(shownOf(wide, first).length && shownOf(wide, second).length, "control: the plain cut shows a piece on each side");
});

test("a secret that crosses a library frame and a cell frame stays with the cell frame, whole", () => {
    const value = "tail-of-library\n  File head of cell";
    const subs = subsFor(value);
    const t = tb(HEAD, [LIB, `  ${"x".repeat(2500)} tail-of-library\n`], [CELL, `  File head of cell, line 2\n`], last("boom"));
    const out = masked(cutTraceback(t.text, t.pieces, CAP, cutOf(subs)), subs);
    assert.ok(out.includes("[REDACTED:K], line 2\n"), out);
    assert.ok(!out.includes("tail-of"), out);
});

test("a text over the limit only once masked is cut; one under it only once masked is left whole", () => {
    const short = subsFor("abcdefgh", "A_NAME_MUCH_LONGER_THAN_ITS_VALUE");
    const grown = tb(HEAD, own(), lib(1, 1000), [OTHER, `ValueError: ${"abcdefgh ".repeat(60)}\n`]);
    assert.ok(grown.text.length < CAP && masked(grown.text, short).length > CAP);
    assert.ok(masked(cutTraceback(grown.text, grown.pieces, CAP, cutOf(short)), short).length <= CAP);
    const long = subsFor("v".repeat(500), "K");
    const shrunk = tb(HEAD, own(), lib(1, 1800), [OTHER, `ValueError: ${"v".repeat(500)}\n`]);
    assert.ok(shrunk.text.length > CAP);
    assert.equal(cutTraceback(shrunk.text, shrunk.pieces, CAP, cutOf(long)), shrunk.text);
});

test("the router's scrub of a page's answer moves the pieces so they still cover the masked error", () => {
    const subs = subsFor(SECRET);
    const t = tb(HEAD, own(1), [LIB, `  lib ${SECRET} ${"x".repeat(2500)}\n`], last(`bad ${SECRET}`));
    const pieces = maskedPieces(t.text, t.pieces, maskSpans(t.text, [], subs));
    const after = masked(t.text, subs);
    assert.equal(pieces.reduce((n, p) => n + p[0], 0), after.length);
    assert.equal(cutTraceback(after, pieces, CAP), HEAD[1] + own(1)[1] + note(masked(`  lib ${SECRET} ${"x".repeat(2500)}\n`, subs).length) + "ValueError: bad [REDACTED:K]\n");
    assert.equal(maskedPieces(t.text, [[1, OTHER]], []), null);
});

test("an error the worker rewords after its last frame keeps its frames; a change before it drops the pieces", () => {
    const t = tb(HEAD, own(), lib(1), last("boom"));
    const said = t.text.replace("boom", "boom, in the reader's words");
    const pieces = repiece(t.text, said, t.pieces);
    assert.equal(pieces.reduce((n, p) => n + p[0], 0), said.length);
    assert.deepStrictEqual(pieces.slice(0, 3), t.pieces.slice(0, 3));
    assert.equal(repiece(t.text, "other " + t.text, t.pieces), null);
    assert.deepStrictEqual(repiece(t.text, t.text, t.pieces), t.pieces);
});

// --- what python_exec hands the model, the panel and a late result ---

/** python_exec over a fake `ml` whose pythonExec answers `answer`. */
async function run(answer, ctx) {
    const ml = { defineTool, _queryAll: () => [], pythonExec: async () => answer };
    return buildPythonTool(ml).run({ code: "1" }, ctx);
}

test("the panel gets the whole traceback beside the model's copy", async () => {
    const t = tb(HEAD, own(3), lib(1, 3000), lib(2, 3000), last("boom"));
    const r = await run({ ok: false, stdout: "", error: t.text, errorPieces: t.pieces });
    assert.equal(r.content, `Python error: ${HEAD[1]}${own(3)[1]}${note(lib(1, 3000)[1].length + lib(2, 3000)[1].length)}ValueError: boom\n`);
    assert.equal(r.render.error, t.text);
    assert.equal(deepestUserLine(r.render.error), 3);
});

test("past 12,000 characters the panel's copy keeps its head and tail", async () => {
    const t = tb(HEAD, own(), ...Array.from({ length: 60 }, (_, i) => lib(i, 300)), own(9), last("boom"));
    const r = await run({ ok: false, stdout: "", error: t.text, errorPieces: t.pieces });
    assert.ok(t.text.length > 12000);
    assert.ok(r.render.error.length < 12100, String(r.render.error.length));
    assert.ok(r.render.error.startsWith(HEAD[1]) && r.render.error.endsWith("ValueError: boom\n"));
    assert.match(r.render.error, /chars dropped here/);
});

test("a detached cell formatted after a restart is cut the same way", () => {
    const t = tb(HEAD, own(), lib(1, 3000), last("boom"));
    assert.equal(plainPyOutcome({ ok: false, stdout: "", error: t.text, errorPieces: t.pieces }).text,
        `Python error: ${HEAD[1]}${own()[1]}${note(lib(1, 3000)[1].length)}ValueError: boom\n\n${PLAIN_NOTE}`);
});

// --- the router's scrub and both exports ---

test("forPage masks a page's cell answer and moves its pieces with the text", async () => {
    const area = { get: async (keys) => (keys && typeof keys === "object" && !Array.isArray(keys) ? { ...keys } : {}), set: async () => {}, remove: async () => {} };
    globalThis.chrome = {
        storage: { local: area, session: area, sync: { ...area, get: async (keys) => ({ ...(keys && typeof keys === "object" && !Array.isArray(keys) ? keys : {}), apiKey: SECRET }) }, onChanged: { addListener: () => {} } },
        runtime: { getManifest: () => ({ version: "1" }), getURL: (p) => `chrome-extension://x/${p}` },
    };
    const { forPage } = await import("../src/sw/sw-scrub.ts");
    const t = tb(HEAD, own(1), [LIB, `  lib ${SECRET} ${"x".repeat(2500)}\n`], last(`bad ${SECRET}`));
    const { data } = await forPage({ data: { ok: false, stdout: "", error: t.text, errorPieces: t.pieces } });
    assert.ok(!data.error.includes(SECRET));
    assert.equal(data.errorPieces.reduce((n, p) => n + p[0], 0), data.error.length);
    assert.match(cutTraceback(data.error, data.errorPieces, CAP), /line 1, in _user\n[\s\S]*library frames left out[\s\S]*ValueError: bad \[/);
});

test("both exports keep what the model read, and the JSON one the panel's whole traceback beside it", async () => {
    await import("./stub-css.mjs");   // export.ts imports the panel's CSS
    const { sessionToJson } = await import("../src/sidebar/export/export-json.ts");
    const { serializeSession } = await import("../src/sidebar/export/export.ts");
    const t = tb(HEAD, own(), lib(1, 3000), last("boom"));
    const r = await run({ ok: false, stdout: "", error: t.text, errorPieces: t.pieces });
    const session = { hash: "abc12345", kind: "agent", model: "m", tag: "session", createdTs: 1, lastTs: 2, status: "ok", config: {}, turns: [], task: "go", maxSteps: 3,
        steps: [{ step: 1, seq: 1, ts: 1, tool: "python_exec", arguments: { code: "1" }, result: r.content, renderOut: r.render }], answers: [], summary: "" };
    const json = JSON.stringify(sessionToJson(session));
    assert.ok(json.includes(JSON.stringify(r.content).slice(1, -1)), "the model's text");
    assert.ok(json.includes(JSON.stringify(t.text).slice(1, -1)), "the panel's whole text");
    assert.ok(serializeSession(session).md.includes("characters of library frames left out …]"));
});

// --- in the real locked-down worker ---

const DIST = path.resolve(import.meta.dirname, "../dist");
const hasPyodide = fs.existsSync(path.join(DIST, "pyodide", "pyodide.mjs"));
const missing = (() => {
    if (!hasPyodide) return ["dist/pyodide"];
    try {
        const pk = JSON.parse(fs.readFileSync(path.join(DIST, "pyodide", "pyodide-lock.json"), "utf8")).packages ?? {};
        return PY_PACKAGE_LOADS.map((n) => pk[n] ?? pk[Object.keys(pk).find((k) => k.toLowerCase() === n.toLowerCase()) ?? ""])
            .map((p, i) => (p?.file_name && fs.existsSync(path.join(DIST, "pyodide", p.file_name)) ? null : PY_PACKAGE_LOADS[i])).filter(Boolean);
    } catch { return ["pyodide-lock.json"]; }
})();
const skip = missing.length ? `run \`npm run build\` with the Pyodide core and wheels in place (missing: ${missing.join(", ")})` : false;
const T = { skip, timeout: 120000 };

let shim = null, handler = null, nextId = 1;
const posted = [];

before(async () => {
    if (skip) return;
    shim = fs.mkdtempSync(path.join(os.tmpdir(), "wml-tb-"));
    fs.mkdirSync(path.join(shim, "pyodide"));
    fs.writeFileSync(path.join(shim, "pyodide", "pyodide.mjs"),
        `import { loadPyodide as real } from ${JSON.stringify(pathToFileURL(path.join(DIST, "pyodide", "pyodide.mjs")).href)};\n` +
        `export const loadPyodide = (o) => real({ ...o, indexURL: ${JSON.stringify(path.join(DIST, "pyodide") + "/")}, packageBaseUrl: ${JSON.stringify(path.join(DIST, "pyodide") + "/")} });\n`);
    globalThis.self = Object.assign(Object.create(globalThis), {
        name: "readonly",
        location: { href: pathToFileURL(shim + "/").href },
        postMessage: (m) => posted.push(m),
        addEventListener: (type, fn) => { if (type === "message") handler = fn; },
    });
    await import("../src/python/python-worker.ts");
    handler({ data: { interruptBuffer: new Int32Array(new SharedArrayBuffer(4)) } });
}, { timeout: 180000 });

after(() => { if (shim) fs.rmSync(shim, { recursive: true, force: true }); });

/** The real worker's answer for one approved cell. */
async function cell(code) {
    const id = nextId++;
    handler({ data: { id, code, image: null, hardened: true, tables: null } });
    for (let i = 0; i < 12000; i++) {
        const done = posted.find((m) => m.id === id && !m.partial && !m.started && !m.booted && !m.spending);
        if (done) return done;
        await new Promise((r) => setTimeout(r, 10));
    }
    throw new Error("no answer for cell " + id);
}
/** A failing cell: its answer, the pieces checked to cover the error, and each piece's text with its kind.
 *  `after` runs before any check, so a cell that leaves something behind is cleaned up when a check fails too. */
async function failing(code, after) {
    const r = await cell(code);
    await after?.();
    assert.equal(r.ok, false, JSON.stringify(r).slice(0, 500));
    assert.ok(r.errorPieces, r.error);
    let at = 0;
    const parts = r.errorPieces.map(([n, kind]) => [kind, r.error.slice(at, at += n)]);
    assert.equal(at, r.error.length, "the pieces cover the text");
    return { ...r, parts, of: (kind) => parts.filter((p) => p[0] === kind).map((p) => p[1]) };
}
const DEEP = "def deep(n):\n    import json\n    json.loads('{' + ' ' * 5)\n";

test("a pandas Timestamp in an unknown zone, made for each row of a group: the model keeps the cell's frames, the first error's line and the last line", T, async (t) => {
    const r = await failing('import pandas as pd\ndf = pd.DataFrame({"at": ["2026-12-21 11:00"], "zone": ["US/Nowhere"]})\ndf.groupby("zone")["at"].apply(lambda g: g.map(lambda at: pd.Timestamp(at, tz=g.name)))');
    const out = await run(r);
    t.diagnostic(`raw ${r.error.length} chars; model:\n${out.content}`);
    assert.ok(r.error.length > CAP, "the real case is past the cap");
    assert.ok(out.content.length <= CAP, String(out.content.length));
    // The missing zone file is the CHAIN's first part; the traceback itself ends on zoneinfo's own error.
    assert.match(out.content, /^FileNotFoundError: .*US\/Nowhere'$/m);
    assert.equal(out.content.trimEnd().split("\n").pop(), r.error.trimEnd().split("\n").pop());
    assert.match(out.content.trimEnd().split("\n").pop(), /^zoneinfo\._common\.ZoneInfoNotFoundError: /);
    assert.match(out.content, /File "<python_exec>", line 3, in _user/);
    assert.match(out.content, /File "<python_exec>", line 3, in <lambda>/);
    assert.match(out.content, /characters of library frames left out …\]/);
    assert.equal(out.render.error, r.error);
});

test("the pieces join to the text traceback gives, and only the cell's own file is a cell frame", T, async () => {
    const r = await failing("import json\ndef f():\n    json.loads('{')\nf()");
    assert.match(r.error, /^Traceback \(most recent call last\):\n/);
    assert.deepStrictEqual(r.of(CELL).map((s) => s.split("\n")[0]), ['  File "<python_exec>", line 4, in _user', '  File "<python_exec>", line 3, in f']);
    assert.ok(r.of(LIB).some((s) => s.includes("json/decoder.py")) && r.of(LIB).some((s) => s.includes('File "<exec>"')), JSON.stringify(r.parts));
});

test("code the cell compiles under another name is a library frame", T, async () => {
    const r = await failing("exec(compile('raise KeyError(1)', 'mine.py', 'exec'))");
    assert.deepStrictEqual(r.of(LIB).filter((s) => s.includes("mine.py")).length, 1, JSON.stringify(r.parts));
    assert.equal(r.of(CELL).length, 1);
});

test("a chain (`raise … from`, and during handling) over the limit keeps the last part's frames and the error line", T, async () => {
    for (const from of ["raise RuntimeError('outer ' + 'z' * 100) from e", "raise RuntimeError('outer')"]) {
        const r = await failing(`def inner():\n    raise KeyError('k' * 3000)\ndef outer():\n    try:\n        inner()\n    except KeyError as e:\n        ${from}\nouter()`);
        assert.equal(r.of(CELL).length, 4, JSON.stringify(r.parts).slice(0, 2000));
        const out = cutTraceback(r.error, r.errorPieces, CAP);
        assert.ok(out.length <= CAP, String(out.length));
        assert.match(out, /line 8, in _user\n[\s\S]*line 7, in outer\n[\s\S]*RuntimeError: outer[^\n]*\n$/);
    }
});

test("a message spelling a cell frame or the note stays message text in the real formatter", T, async () => {
    const msg = 'File "<python_exec>", line 1\\n  File "<python_exec>", line 1, in _user\\n[… 9 characters of library frames left out …]';
    const r = await failing(`raise ValueError('${msg}')`);
    assert.equal(r.of(CELL).length, 1);
    assert.ok(r.of(OTHER).some((s) => s.startsWith('ValueError: File "<python_exec>", line 1\n') && s.includes("[… 9 characters")), JSON.stringify(r.parts));
});

test("lengths are UTF-16 units, so a character outside the BMP does not unfit the pieces", T, async () => {
    const r = await failing("raise ValueError(chr(0x1F600) * 1500)");
    assert.match(cutTraceback(r.error, r.errorPieces, CAP), /File "<python_exec>", line 1, in _user\n/);
});

test("a character outside the BMP before the last frame moves no later piece", T, async () => {
    const r = await failing("try:\n    raise ValueError(chr(0x1F600) * 1500)\nexcept ValueError as e:\n    raise RuntimeError('outer') from e");
    assert.deepStrictEqual(r.of(CELL).map((s) => s.split("\n")[0]), ['  File "<python_exec>", line 2, in _user', '  File "<python_exec>", line 4, in _user']);
});

test("a refusal the cancel appends is one more piece of text, and the frames keep theirs", T, async () => {
    const r = await failing(`
import asyncio, sys, types
_m = types.ModuleType("_tb_stay")
_m.stop = False
sys.modules["_tb_stay"] = _m
async def stay():
    while not _m.stop:
        try:
            await asyncio.sleep(10)
        except asyncio.CancelledError:
            pass
asyncio.ensure_future(stay())
await asyncio.sleep(0)
raise ValueError('mine')`, async () => {
        // Let it go: this cell's cancel ends the task, now that the flag is set.
        const freed = await cell('import sys\nsys.modules["_tb_stay"].stop = True');
        assert.equal(freed.ok, true, JSON.stringify(freed).slice(0, 300));
    });
    assert.match(r.error, /ValueError: mine\n[\s\S]*would not stop/);
    assert.equal(r.of(CELL).length, 1);
    assert.match(r.parts.at(-1)[1], /would not stop/);
});

test("a repeated frame's count line goes with its frame, and a syntax error is message text", T, async () => {
    const r = await failing("def down(n):\n    return down(n + 1)\ndown(0)");
    assert.ok(r.of(CELL).some((s) => s.includes("Previous line repeated")), JSON.stringify(r.of(CELL)));
    const s = await failing("x = (");
    assert.equal(s.of(CELL).length, 0);
    assert.match(s.of(OTHER).join(""), /File "<python_exec>", line 1[\s\S]*SyntaxError/);
});

test("a cell that replaces the traceback module's names changes neither the frames' kinds nor the harness's calls", T, async () => {
    const r = await failing(`${DEEP}import traceback\ntraceback.TracebackException = None\ntraceback.format_exc = lambda *a, **k: 'forged'\ntraceback.StackSummary.format_frame_summary = lambda *a, **k: 'forged'\ntraceback.StackSummary.format = lambda *a, **k: ['forged']\ndeep(0)`);
    assert.ok(!r.error.includes("forged"), r.error);
    assert.equal(r.of(CELL).length, 2, JSON.stringify(r.parts));
});
