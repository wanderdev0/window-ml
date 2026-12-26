// served-text.test.mjs — JSON text served to code is masked per string literal (src/secret-fake.ts `fakeServedText`,
// SECRET_HANDLES.md, "What the worker serves to code is faked"): the text parses to what masking the parsed value gives,
// any text is read without a throw, a text holding nothing registered keeps every byte, and each place that serves text
// uses it.
import { test } from "node:test";
import assert from "node:assert/strict";
import { IDBFactory, IDBKeyRange } from "fake-indexeddb";

const NAME = "DB_PASS";
const VALUE = "hunter2/correct-horse";
const local = { ml_secret_registry: [{ name: NAME, value: VALUE }] };
globalThis.indexedDB = new IDBFactory();
globalThis.IDBKeyRange = IDBKeyRange;
globalThis.chrome = {
    runtime: { id: "ext-id", getURL: (p) => p, onMessage: { addListener() {} } },
    storage: {
        sync: { get: async (d) => ({ ...(d ?? {}) }), set: async () => {} },
        local: {
            get: async (k) => {
                if (typeof k === "string") return k in local ? { [k]: local[k] } : {};
                if (Array.isArray(k)) return Object.fromEntries(k.filter((x) => x in local).map((x) => [x, local[x]]));
                return Object.fromEntries(Object.entries(k ?? {}).map(([x, d]) => [x, x in local ? local[x] : d]));
            },
            set: async (o) => { Object.assign(local, o); }, remove: async () => {},
        },
        session: { get: async () => ({}), set: async () => {}, remove: async () => {} },
        onChanged: { addListener() {} },
    },
    alarms: { create() {}, onAlarm: { addListener() {} } },
};

const { fakeServedText, fakeSecretText, fakeStrings, fakeValue, deriveFakes, sessionFakeKey, namedForms, findSlots, resolveSlots, applySplice } = await import("../src/secret-fake.ts");
const { sessionFakeForms } = await import("../src/sw/sw-fake-key.ts");
const { derefWhole, fakeToken } = await import("../src/sw/worker-readonly-ml.ts");
const { wireFake } = await import("../src/sw/sw-ml-wire.ts");
const { storeHeld } = await import("../src/sw/sw-values.ts");
const { pipeStages } = await import("../src/pointers/token-pipe.ts");
const { DerefText } = await import("../src/tools/deref-read.ts");

const key = await sessionFakeKey(Uint8Array.from({ length: 32 }, (_, i) => i), "s1");
/** The forms of `values`, as the registry gives them. */
const formsOf = (...values) => deriveFakes(key, namedForms([], values.map((value, i) => ({ name: `V${i}`, value }))));
/** Every UTF-16 unit of `s` as a JSON escape. */
const escaped = (s) => Array.from({ length: s.length }, (_, i) => `\\u${s.charCodeAt(i).toString(16).padStart(4, "0")}`).join("");
/** `s` as a JSON string literal holds it, without the quotes. */
const literal = (s) => JSON.stringify(s).slice(1, -1);
/** A parsed JSON value with each of its strings and keys masked alone: what the masked text must parse to. */
const maskParsed = (v, forms) => typeof v === "string" ? fakeSecretText(v, forms)
    : Array.isArray(v) ? v.map((x) => maskParsed(x, forms))
        : v && typeof v === "object" ? Object.fromEntries(Object.entries(v).map(([k, x]) => [fakeSecretText(k, forms), maskParsed(x, forms)])) : v;

const VALUES = { "a slash": VALUE, "a quote and a backslash": "ma\"de\\up/Value 9", "a surrogate pair": "made😀up-Value-é9", "under 8 bytes": "ab/c" };

// --- the text parses to what masking the parsed value gives ---

for (const [what, value] of Object.entries(VALUES)) {
    test(`a value with ${what}: every spelling of it parses to the mask of the parsed value`, async () => {
        const forms = await formsOf(value), q = literal(value);
        const first = value[0], last = value.at(-1);
        const docs = {
            plain: `{"a":"${q}"}`,
            "a slash escaped": `{"a":"${q.replace("/", "\\/")}"}`,
            "every character escaped": `{"a":"${escaped(value)}"}`,
            "hex digits in capitals": `{"a":"${escaped(value).replace(/[a-f]/g, (c) => c.toUpperCase())}"}`,
            "the first character escaped": `{"a":"${escaped(first)}${q.slice(1)}"}`,
            "the last character escaped": `{"a":"x${q.slice(0, -1)}${escaped(last)}y"}`,
            "in a key": `{"${escaped(value)}":1}`,
            "after white space and a byte order mark": `\ufeff \n[{"a":"${escaped(value)}"}]`,
            "a string alone": `"${escaped(value)}"`,
            "nested, between other escapes": `[1,["\\n${escaped(value)}\\t"]]`,
            "twice": `["${escaped(value)}${escaped(value)}","${q}"]`,
        };
        for (const [spelling, text] of Object.entries(docs)) {
            const got = JSON.parse(fakeServedText(text, forms).trim());
            assert.deepEqual(got, maskParsed(JSON.parse(text.trim()), forms), spelling);
            assert.notDeepEqual(got, JSON.parse(text.trim()), `${spelling}: something was masked`);
        }
    });
}

test("values that overlap, contain or touch each other, in 5,000 generated documents: the same as the mask of the parsed value", async () => {
    const values = ["abcdefgh/1", "gh/1-xyz\"9", "abcd", "é😀-value"];
    const forms = await formsOf(...values);
    const pieces = [...values, "abcdefgh/1-xyz\"9", "ab", "\\", "u0041", "é", "😀", "\n", " "];
    let seed = 5;
    const pick = (n) => (seed = (seed * 48271) % 2147483647) % n;
    let masked = 0;
    for (let i = 0; i < 5000; i++) {
        let value = "";
        for (let k = pick(5) + 1; k--;) value += pieces[pick(pieces.length)];
        const spelled = [...value].map((c) => pick(4) === 0 ? escaped(c) : c === "/" && pick(2) ? "\\/" : literal(c)).join("");
        const text = `{"k":["${spelled}",${JSON.stringify(value)}]}`;
        const want = fakeSecretText(value, forms);
        assert.deepEqual(JSON.parse(fakeServedText(text, forms)), { k: [want, want] }, text);
        if (want !== value) masked++;
    }
    assert.ok(masked > 2000, `${masked} documents held a value`);
});

test("one line of a longer text is masked as it is alone, after a line with a stray quote", async () => {
    const forms = await formsOf(VALUE), line = `{"a":"${escaped(VALUE)}"}`;
    const out = fakeServedText(`5" pipe\n${line}\n{"a":2}`, forms).split("\n");
    assert.equal(out.length, 3);
    assert.deepEqual(JSON.parse(out[1]), { a: forms[0].fake });
});

// --- a string that holds escaped text is masked at each level of it ---

/** Asserts that no level of `text`, parsed again and again from its one string, holds a value, and that each level parses. */
const heldAtEveryLevel = (text, depth, values, what) => {
    let at = text;
    for (let k = 0; k <= depth; k++) {
        for (const value of values) assert.ok(!at.includes(value), `${what}: level ${k} holds a value`);
        if (k < depth) at = JSON.parse(at);
    }
    return at;
};

test("text nested 2, 3 and 5 levels deep: no level holds a value, in any spelling, and every level parses", async () => {
    for (const [what, value] of Object.entries(VALUES)) {
        const forms = await formsOf(value);
        for (const depth of [2, 3, 5]) for (const [spelling, inner] of Object.entries({
            written: JSON.stringify({ a: value }), escaped: `{"a":"${escaped(value)}"}`, "half escaped": `{"a":"${literal([...value].slice(0, 2).join(""))}${escaped([...value].slice(2).join(""))}"}`, "in a key": `{"${escaped(value)}":"a"}`,
        })) {
            let text = inner;
            for (let k = 1; k < depth; k++) text = k % 2 ? JSON.stringify(text) : `"${escaped(text)}"`;
            const got = heldAtEveryLevel(fakeServedText(text, forms), depth - 1, [value], `${what}, ${spelling}, ${depth}`);
            assert.deepEqual(JSON.parse(got), maskParsed(JSON.parse(inner), forms), `${what}, ${spelling}, ${depth}: the last parse gives the mask of the value`);
        }
    }
});

test("a value whose backslash is itself spelled as an escape is masked: \\u005cu0041, and a chain of 1,000 of them", async () => {
    const forms = await formsOf(VALUE), rest = VALUE.slice(1), first = VALUE.charCodeAt(0).toString(16).padStart(4, "0");
    for (const n of [1, 2, 1000]) {
        const text = `{"a":"\\u005c${"u005c".repeat(n - 1)}u${first}${rest}"}`;
        assert.equal(fakeServedText(text, forms), `{"a":"${forms[0].fake}"}`, `${n}`);
    }
});

test("a cut or half a surrogate pair at a deeper level keeps its bytes, and the value beside it is masked", async () => {
    const forms = await formsOf(VALUE);
    for (const tail of ["\\ud83d", "\\ude00", "\\u12", "\\", "\\u"]) {
        const text = JSON.stringify(`{"a":"${escaped(VALUE)}${tail}`);
        assert.equal(fakeServedText(text, forms), JSON.stringify(`{"a":"${forms[0].fake}${tail}`));
        const cut = text.slice(0, -1);
        assert.equal(fakeServedText(cut, forms), JSON.stringify(`{"a":"${forms[0].fake}${tail}`).slice(0, -1));
    }
});

test("a match in the text that covers part of an escape masks the whole escape, so the text parses", async () => {
    const forms = await formsOf("network-key-9", "tail-value\\");
    const out = fakeServedText(String.raw`{"a":"x\network-key-9","b":"tail-value\ny"}`, forms);
    assert.ok(!out.includes("network-key-9") && !out.includes("tail-value"));
    assert.deepEqual(Object.keys(JSON.parse(out)), ["a", "b"]);
});

test("a value that contains the decoded or the spelled form of another is masked whole at every level", async () => {
    const values = [String.raw`foo\u0041barSECRET9`, "fooAbar"], forms = await formsOf(...values);
    const out = fakeServedText(`x ${values[0]} y ${values[1]}`, forms);
    assert.ok(!/foo|bar|SECRET/.test(out), out);
});

test("a write of the fake written for a value two levels down restores the file's value", async () => {
    const forms = await formsOf(VALUE), enc = new TextEncoder();
    const written = enc.encode(fakeServedText(JSON.stringify(`{"a":"${escaped(VALUE)}"}`), forms)), file = enc.encode(JSON.stringify(`{"a":"${VALUE}"}`));
    const { parts, literal: left } = resolveSlots(findSlots(written, forms), file, forms);
    assert.equal(left, 0);
    assert.equal(new TextDecoder().decode(applySplice(written, file, parts)), new TextDecoder().decode(file));
});

test("a write of the fake to a file that holds the value only in an escaped spelling leaves the fake as written", async () => {
    const forms = await formsOf(VALUE), enc = new TextEncoder(), dec = new TextDecoder();
    const text = `{"a":"${escaped(VALUE)}"}`, written = enc.encode(fakeServedText(text, forms)), file = enc.encode(text);
    const { parts, restored, literal: left } = resolveSlots(findSlots(written, forms), file, forms);
    assert.deepEqual([parts, restored.size, left], [[], 0, 1]);
    const landed = dec.decode(applySplice(written, file, parts));
    assert.equal(landed, `{"a":"${forms[0].fake}"}`);
    assert.ok(!landed.includes(VALUE) && !landed.includes(escaped(VALUE)));
});

test("a text past the budget does not parse: `json` is undefined and JSON.parse throws its ordinary error", async () => {
    const run = "served-5", hex = VALUE.charCodeAt(0).toString(16).padStart(4, "0");
    const out = `{"a":"\\u005c${"u005c".repeat(1e6)}u${hex}${VALUE.slice(1)}"}`;
    const { value, meta } = await derefWhole(run, resolver({ id: "abc1234", tool: "fetch_url", kind: "json", out, t: 0, step: 1 }), "@tool:abc1234", []);
    assert.ok(!value.includes(VALUE.slice(1)));
    assert.equal(new DerefText(value, meta, async () => null).json, undefined);
    assert.throws(() => JSON.parse(value), SyntaxError);
});

test("the work is bounded: 5 MB of backslashes keep every byte; where the budget ends before the escapes do, the rest of the text is masked, a value below that level with it", async () => {
    const forms = await formsOf(VALUE), slashes = "\\".repeat(5e6);
    assert.ok(fakeServedText(slashes, forms) === slashes);
    // Each copy reads one escape of the chain, so the budget (8 times the text and 16 MB) ends a million levels early.
    const down = `\\u005c${"u005c".repeat(1e6)}`, hex = (i) => VALUE.charCodeAt(i).toString(16).padStart(4, "0");
    for (const [what, i] of Object.entries({ "its first character spelled": 0, "one in the middle": 9, "its last": VALUE.length - 1 })) {
        const text = `{"n":"${"n".repeat(1000)}","a":"${VALUE.slice(0, i)}${down}u${hex(i)}${VALUE.slice(i + 1)}"}`, out = fakeServedText(text, forms);
        const [before, after] = [VALUE.slice(0, i), VALUE.slice(i + 1)];
        assert.ok(!before || !out.includes(before), `${what}: the part before is there`);
        assert.ok(!out.includes(after || VALUE), `${what}: the part after is there`);
        assert.match(out, /^\{"n":"n{500,1000}[^*]{0,8}\*+$/, `${what}: the text before it stays, and nothing after the first unread escape does`);
    }
});

// --- any text is read, and one holding nothing registered keeps every byte ---

test("a text cut anywhere, and one with half a surrogate pair, is masked without a throw", async () => {
    const forms = await formsOf(VALUE), text = `{"p":"${literal(VALUE)}","a":"${escaped(VALUE)}"}`;
    for (let i = 0; i <= text.length; i++) for (const tail of ["", "\\ud83d", "\\ude00\"}", "\\ud83dx"]) {
        const cut = text.slice(0, i) + tail, out = fakeServedText(cut, forms);
        assert.ok(!out.includes(VALUE), cut);
        assert.ok(!out.includes(escaped(VALUE)), cut);
    }
});

test("a whole value followed by text that is not JSON is masked", async () => {
    const forms = await formsOf(VALUE);
    assert.equal(fakeServedText(`{"a":"${escaped(VALUE)}", oops`, forms), `{"a":"${forms[0].fake}", oops`);
});

test("a text holding nothing registered keeps every byte: long numbers, repeated names, a script line, a path, a pattern", async () => {
    const forms = await formsOf(VALUE);
    for (const text of [
        "{ \"n\": 12345678901234567890, \"d\":1, \"d\":2,  \"e\":\"a\\/b\\u00e9\\ud83d\\ude00\" }",
        "const s = \"a\\u0062c\\n\", t = 'it\\'s \\x41';", "C:\\new\\users\\bob\\", "/\\\\\\d+\\.\\/b\\u{1F600}/u", "\\", "\\u", "\\u12", "\ufeff\"\\u0041\"",
        JSON.stringify(JSON.stringify({ a: "caf\u00e9\n\t\"q\"", b: "C:\\x" })), "\\\\\\u00e9 \\u005cu0041",
    ]) assert.equal(fakeServedText(text, forms), text);
});

test("only the characters of a match are rewritten: the escapes around it stay as they were written", async () => {
    const forms = await formsOf(VALUE);
    assert.equal(fakeServedText(`{"u":"\\u00e9\\/${escaped(VALUE)}\\u000a","n":1.50}`, forms), `{"u":"\\u00e9\\/${forms[0].fake}\\u000a","n":1.50}`);
});

test("a string holding the escaped spelling of a value is masked too; one that spells nothing registered keeps its escaped backslash", async () => {
    const forms = await formsOf("A-Value-99");
    assert.equal(fakeServedText('{"a":"\\\\u0041-Value-99"}', forms), `{"a":"${forms[0].fake}"}`);
    assert.equal(fakeServedText('{"a":"\\\\u0041-Value-98"}', forms), '{"a":"\\\\u0041-Value-98"}');
    assert.deepEqual(JSON.parse(fakeServedText('{"a":"\\\\\\u0041-Value-99"}', forms)), { a: `\\${forms[0].fake}` });
});

test("many strings are masked in one joined call as each is alone, an escape at a string's end included", async () => {
    const forms = await formsOf(VALUE);
    const strings = [`"${escaped(VALUE)}"`, "ends in \\", "u0041", "\\ud83d", "\\ude00", literal(VALUE), ""];
    assert.deepEqual(fakeStrings(strings, forms, fakeServedText), strings.map((s) => fakeServedText(s, forms)));
});

/** How many bytes `run` reads for escapes: each copy of a text is searched for its first backslash once. */
const bytesRead = async (run) => {
    const real = Uint8Array.prototype.indexOf;
    let n = 0;
    Uint8Array.prototype.indexOf = function (...a) { if (a.length === 1 && a[0] === 0x5c) n += this.length; return real.apply(this, a); };
    try { await run(); } finally { Uint8Array.prototype.indexOf = real; }
    return n;
};
/** A text of 15,006 characters that gives up one escape a copy: 3,001 copies to its end. */
const CHAIN = `\\u005c${"u005c".repeat(3000)}`;
/** The most that texts of `length` bytes together may read in one call: a joined pass, then each alone, 16 MB over both. */
const mostRead = (length) => 18 * length + 16_000_000;

test("many strings in one call read no more than one may past their own shares, and a string beside them is masked as it is alone", async () => {
    const forms = await formsOf(VALUE), twice = JSON.stringify({ k: `{"k":"${escaped(VALUE)}"}` });
    const strings = [...Array(20).fill(CHAIN), twice, "plain"], length = strings.join("\u0000").length;
    for (const [what, call] of Object.entries({
        "the strings of one call": () => fakeStrings(strings, forms, fakeServedText),
        "an answer's strings": () => fakeValue(strings, forms),
    })) {
        let out;
        const n = await bytesRead(async () => { out = await call(); });
        assert.ok(n > 16_000_000, `${what}: control, the pool was spent: ${n}`);
        assert.ok(n <= mostRead(length), `${what}: ${n} bytes read, at most ${mostRead(length)}`);
        assert.equal(out.length, strings.length);
        assert.deepEqual(out.slice(-2), [fakeServedText(twice, forms), "plain"], what);
    }
});

const TOKEN = `ghp_${"a1B2".repeat(9)}`;

test("a GitHub token that is not registered is masked in a text with escapes: beside one, and spelled with them", async () => {
    const forms = await formsOf(VALUE);
    for (const text of [`{"a":"\\n${TOKEN}"}`, `{"a":"\\n${escaped(TOKEN)}"}`, `{"a":"\\n${TOKEN.slice(0, 20)}${escaped(TOKEN.slice(20))}"}`]) {
        assert.deepEqual(JSON.parse(fakeServedText(text, forms)), { a: `\n${"*".repeat(TOKEN.length)}` }, text);
    }
});

test("a text that starts with a byte order mark keeps it when something in it is masked", async () => {
    const forms = await formsOf(VALUE);
    assert.equal(fakeServedText(`\ufeff{"a":"${escaped(VALUE)}"}`, forms), `\ufeff{"a":"${forms[0].fake}"}`);
});

test("at the end of a cut text, the start of a GitHub token and of a form written in the other case are masked", async () => {
    const URL = "http://box.example:3000/api", before = '{"a":"\\n';
    const forms = await deriveFakes(key, namedForms([[{ slug: "window-ml-server", subs: [{ find: URL, put: "[server]", ci: true }] }]], []));
    for (const [what, open] of Object.entries({
        "a token's prefix": "ghp", "a token's body": TOKEN.slice(0, 20), "a token spelled with escapes": escaped(TOKEN.slice(0, 20)),
        "the other case": "HTTP://Box.Example:30", "the other case, with escapes": escaped("HTTP://Box.Example:30"),
    })) {
        assert.match(fakeServedText(before + open, forms, true).slice(before.length), /^\*+$/, what);
        assert.equal(fakeServedText(before + open, forms), before + open, `${what}: control, in a text that was not cut it stays`);
    }
});

test("a string with U+0000 of its own beside one that is masked to its end: every string stays in its place", async () => {
    const forms = await formsOf(VALUE), strings = ["a\u0000b", "c", "x".repeat(200) + CHAIN, "last"], out = fakeStrings(strings, forms, fakeServedText);
    assert.deepEqual([out[0], out[1], out[3]], [strings[0], strings[1], "last"]);
    assert.match(out[2], /\*$/, "control: the mask of it ran to its end");
});

test("the fake written for an escaped value is the session's own: a write of it restores the value", async () => {
    const forms = await formsOf(VALUE);
    const written = fakeServedText(`{"a":"${escaped(VALUE)}"}`, forms);
    const bytes = new TextEncoder().encode(written), file = new TextEncoder().encode(`{"a":"${VALUE}"}`);
    const { parts } = resolveSlots(findSlots(bytes, forms), file, forms);
    assert.equal(new TextDecoder().decode(applySplice(bytes, file, parts)), `{"a":"${VALUE}"}`);
});

// --- each place that serves text ---

const TEXT = `{"user":"a\\/b","pass":"${escaped(VALUE)}"}`;
/** Asserts that `text` parses to the pair with the session's fake of the value. */
const heldFaked = async (text, session) => {
    const fake = (await sessionFakeForms(session)).find((f) => f.find === VALUE).fake;
    assert.deepEqual(JSON.parse(text), { user: "a/b", pass: fake });
};
/** A resolver that answers one held value, masking as the run's does. */
const resolver = (value, meta = {}) => (ref, pipe, limits, mask) => {
    const v = mask ? mask(value) : value;
    return { value: v.out, meta: { id: v.id, tool: v.tool, kind: v.kind, step: v.step, ...meta } };
};

test("a pointer's text, its parsed `json`, and a stored whole with and without a pipe", async () => {
    const run = "served-1";
    const value = { id: "abc1234", tool: "fetch_url", kind: "json", out: TEXT, t: 0, step: 1 };
    const small = await derefWhole(run, resolver(value), "@tool:abc1234", []);
    await heldFaked(small.value, run);
    await heldFaked(JSON.stringify(new DerefText(small.value, small.meta, async () => null).json), run);
    const row = await storeHeld(new Blob([`${TEXT}\n{"n":1}\n`]), "text", "https://data.example/w", run);
    const stored = resolver({ ...value, out: "preview" }, { value: row.key });
    await heldFaked((await derefWhole(run, stored, "@tool:abc1234", [])).value.split("\n")[0], run);
    const fake = (await sessionFakeForms(run)).find((f) => f.find === VALUE).fake;
    assert.equal((await derefWhole(run, stored, "@tool:abc1234", pipeStages("head -1 | .pass"))).value.trim(), fake, "a pipe parses one line of it");
});

test("a field that is JSON text itself, taken out by a pipe or by `json`: a parse of it gives the fake", async () => {
    const run = "served-4", outer = JSON.stringify({ body: TEXT });
    const value = { id: "abc1234", tool: "fetch_url", kind: "json", out: outer, t: 0, step: 1 };
    const whole = await storeHeld(new Blob([`${outer}\n`]), "text", "https://data.example/n", run), attached = await storeHeld(new Blob([`${outer}\n`]), "text", "n.json", run);
    const reads = {
        "in memory": [resolver(value), "@tool:abc1234"],
        "stored whole": [resolver({ ...value, out: "preview" }, { value: whole.key }), "@tool:abc1234"],
        "an attached file": [resolver({ ...value, tool: "attached", kind: "text", out: "a file" }, { value: attached.key, file: { id: "f1", name: "n.json", lines: 1 } }), "@file:f1"],
    };
    for (const [what, [deref, ref]] of Object.entries(reads)) {
        const read = await derefWhole(run, deref, ref, []);
        await heldFaked(new DerefText(read.value, read.meta, async () => null).json.body, run);
        if (what === "in memory") continue;   // this resolver runs no pipe; the store's reads do
        for (const pipe of [".body", "head -1 | .body"]) await heldFaked((await derefWhole(run, deref, ref, pipeStages(pipe))).value, run);
    }
});

test("an attached file's text", async () => {
    const run = "served-2";
    const row = await storeHeld(new Blob([`${TEXT}\n`]), "text", "a.json", run);
    const deref = resolver({ id: "abc1234", tool: "attached", kind: "text", out: "a file", t: 0, step: 0 }, { value: row.key, file: { id: "f1", name: "a.json", lines: 2 } });
    await heldFaked((await derefWhole(run, deref, "@file:f1", [])).value, run);
});

test("a fetch's `text` reads as its `json` does, over the wire and as a member", async () => {
    const forms = await sessionFakeForms("served-3");
    const result = { url: "https://data.example/u", type: "json", text: TEXT, json: JSON.parse(TEXT) };
    for (const out of [wireFake(forms)(result), fakeValue(result, forms)]) {
        await heldFaked(out.text, "served-3");
        assert.deepEqual(JSON.parse(out.text), out.json);
    }
});

// --- upgrade ---

test("UPGRADE: a pointer an older build stored is masked when it is read, and stays as it was stored", async () => {
    const forms = await sessionFakeForms("served-4");
    const old = { id: "abc1234", tool: "fetch_url", kind: "json", out: TEXT, t: 1766600000000, step: 3, call: { url: "https://data.example/u" } };
    const before = structuredClone(old);
    await heldFaked(fakeToken(old, forms).out, "served-4");
    assert.deepEqual(old, before);
});
