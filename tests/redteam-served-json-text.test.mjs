// redteam-served-json-text.test.mjs — JSON text served to code is masked per string literal: code that parses a
// served text, once or again and again, never holds a registered value, whatever spelling it was written in, and the
// text still parses where it parsed. Made-up values only. Private, local.
// guards: src/secret-fake.ts fakeServedText; src/sw/worker-readonly-ml.ts derefWhole; src/sw/sw-ml-wire.ts wireFake;
// src/sw/sw-values.ts readStoredColumns; src/sw/sw-run-host.ts tasks.
import { test } from "node:test";
import assert from "node:assert/strict";
import { IDBFactory, IDBKeyRange } from "fake-indexeddb";

const NAME = "DB_PASS";
const VS = "ZQ7slash/Value-9a";       // a slash
const VQ = 'ZQ8quote"back\\Value-8b';  // a double quote and a backslash
const VE = "ZQ9emoji😀Value-7é";        // a surrogate pair and a non-ASCII character
const VN = "ZQ6nul\u0000Value-6c";      // U+0000
const VB = "ZQ5back\\Value-8b";        // one backslash
const local = { ml_secret_registry: [{ name: NAME, value: VS }] };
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
const { serveWireCall } = await import("../src/sw/ml-wire-serve.ts");
const { storeHeld, readStoredColumns } = await import("../src/sw/sw-values.ts");
const { pipeStages } = await import("../src/pointers/token-pipe.ts");
const { DerefText } = await import("../src/tools/deref-read.ts");
const { maskedSheet } = await import("../src/session/xlsx-mask.ts");
const { fakeStoredTable, fakeSpans } = await import("../src/python/table-fake.ts");
const { filesPreviewServer } = await import("../src/session/files-preview-serve.ts");
const { RangedReader } = await import("../src/session/ranged-reader.ts");
const { readWorkbook } = await import("../src/session/xlsx-read.ts");
const { xlsx } = await import("./fixtures/xlsx-file.mjs");
const { forPage } = await import("../src/sw/sw-scrub.ts");
const { runOn, returnedValue } = await import("./isolated-harness.mjs");
const { fakeNativeHost } = await import("./fake-native-host.mjs");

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

/** Whether any string or key anywhere in `v` holds `value`. */
const holds = (v, value) => typeof v === "string" ? v.includes(value)
    : Array.isArray(v) ? v.some((x) => holds(x, value))
        : v && typeof v === "object" ? Object.entries(v).some(([k, x]) => k.includes(value) || holds(x, value)) : false;

/** A resolver that answers one held value, masking as the run's does. */
const resolver = (value, meta = {}) => (ref, pipe, limits, mask) => {
    const v = mask ? mask(value) : value;
    return { value: v.out, meta: { id: v.id, tool: v.tool, kind: v.kind, step: v.step, ...meta } };
};

/** The spellings of `value` a JSON text can hold it in, as documents whose top level is `{"a": …}` or the value itself. */
const spellings = (value) => {
    const q = literal(value), first = value[0], last = value.at(-1);
    return {
        plain: `{"a":"${q}"}`,
        "a slash escaped": `{"a":"${q.replace(/\//g, "\\/")}"}`,
        "every character escaped": `{"a":"${escaped(value)}"}`,
        "hex digits in capitals": `{"a":"${escaped(value).replace(/[a-f]/g, (c) => c.toUpperCase())}"}`,
        "the first character escaped": `{"a":"${escaped(first)}${q.slice(1)}"}`,
        "the last character escaped": `{"a":"x${q.slice(0, -1)}${escaped(last)}y"}`,
        "half raw and half escaped": `{"a":"${literal(value.slice(0, value.length >> 1))}${escaped(value.slice(value.length >> 1))}"}`,
        "in a key": `{"${escaped(value)}":1}`,
        "after white space and a byte order mark": `\ufeff \n[{"a":"${escaped(value)}"}]`,
        "a string alone": `"${escaped(value)}"`,
        "nested, between other escapes": `[1,["\\n${escaped(value)}\\t"]]`,
        "twice": `["${escaped(value)}${escaped(value)}","${q}"]`,
    };
};

/** What `doc` must parse to once masked: the mask of its own parse. */
const maskedDoc = (doc, forms) => JSON.stringify(maskParsed(JSON.parse(doc.trim()), forms));

// --- R1: every spelling, at each place that serves text ---

const SERVED_VALUES = [VS, VQ, VE];

test("R1 spelling enumeration, pointer text and its parsed json: every spelling parses to the mask of the parsed value", async () => {
    for (const value of SERVED_VALUES) {
        const forms = await formsOf(value);
        for (const [spelling, doc] of Object.entries(spellings(value))) {
            const token = { id: "abc1234", tool: "fetch_url", kind: "json", out: doc, t: 0, step: 1 };
            const read = await derefWhole("r1-ptr", resolver(token), "@tool:abc1234", [], undefined, forms);
            assert.equal(JSON.stringify(JSON.parse(read.value.trim())), maskedDoc(doc, forms), `${value} ${spelling}: the text`);
            const parsed = new DerefText(read.value, read.meta, async () => null).json;
            if (spelling === "a string alone") assert.equal(parsed, undefined, "a string is not an object or array");
            else {
                assert.ok(!holds(parsed, value), `${value} ${spelling}: the parsed json`);
                assert.equal(JSON.stringify(parsed), maskedDoc(doc, forms), `${value} ${spelling}: the parsed json is the masked value`);
            }
        }
    }
});

test("R1 spelling enumeration, stored whole unpiped and piped: every spelling parses to the mask of the parsed value", async () => {
    for (const value of SERVED_VALUES) {
        const forms = await formsOf(value);
        for (const [spelling, doc] of Object.entries(spellings(value))) {
            const row = await storeHeld(new Blob([doc]), "text", "https://data.example/r1.json", "r1-stored");
            const deref = resolver({ id: "abc1234", tool: "fetch_url", kind: "text", out: "preview", t: 0, step: 1 }, { value: row.key });
            const read = await derefWhole("r1-stored", deref, "@tool:abc1234", [], undefined, forms);
            assert.equal(JSON.stringify(JSON.parse(read.value.trim())), maskedDoc(doc, forms), `${value} ${spelling}: unpiped`);
            if (doc.startsWith('{"a":')) {
                const piped = await derefWhole("r1-stored", deref, "@tool:abc1234", pipeStages("head -1 | .a"), undefined, forms);
                assert.ok(!piped.value.includes(value), `${value} ${spelling}: the piped field`);
            }
        }
    }
});

test("R1 spelling enumeration, an attached file: every spelling parses to the mask of the parsed value", async () => {
    for (const value of SERVED_VALUES) {
        const forms = await formsOf(value);
        for (const [spelling, doc] of Object.entries(spellings(value))) {
            const row = await storeHeld(new Blob([doc]), "text", "r1.txt", "r1-file");
            const deref = resolver({ id: "abc1234", tool: "attached", kind: "text", out: "a file", t: 0, step: 0 }, { value: row.key, file: { id: "f1", name: "r1.txt", lines: 1 } });
            const read = await derefWhole("r1-file", deref, "@file:f1", [], undefined, forms);
            assert.equal(JSON.stringify(JSON.parse(read.value.trim())), maskedDoc(doc, forms), `${value} ${spelling}`);
        }
    }
});

test("R1 spelling enumeration, a fetch's text and json: every spelling parses to the mask of the parsed value", async () => {
    for (const value of SERVED_VALUES) {
        const forms = await formsOf(value);
        for (const [spelling, doc] of Object.entries(spellings(value))) {
            const result = { url: "https://data.example/u", type: "json", text: doc, json: JSON.parse(doc.trim()) };
            for (const out of [wireFake(forms)(result), fakeValue(result, forms)]) {
                assert.equal(JSON.stringify(JSON.parse(out.text.trim())), maskedDoc(doc, forms), `${value} ${spelling}: text`);
                assert.ok(!holds(out.json, value), `${value} ${spelling}: json`);
                assert.equal(JSON.stringify(out.json), maskedDoc(doc, forms), `${value} ${spelling}: json is the masked value`);
            }
        }
    }
});

test("R1 spelling enumeration, a table answer over the wire and a stored table's columns: every spelling parses to the mask of the parsed value", async () => {
    for (const value of SERVED_VALUES) {
        const forms = await formsOf(value);
        for (const [spelling, doc] of Object.entries(spellings(value))) {
            const answer = { kind: "rows", columns: { pass: [doc] }, rows: [[doc]] };
            const faked = wireFake(forms)(answer);
            assert.ok(!holds(faked, value), `${value} ${spelling}: wire answer`);
            assert.equal(JSON.stringify(JSON.parse(faked.columns.pass[0].trim())), maskedDoc(doc, forms), `${value} ${spelling}: wire column`);
            const cell = `"${doc.replace(/"/g, '""')}"`;
            const row = await storeHeld(new Blob([`pass\n${cell}\n`]), "csv", "r1.csv", "r1-table");
            const cols = await readStoredColumns(row.key, ["pass"], {}, forms);
            assert.ok(!holds(cols.columns, value), `${value} ${spelling}: stored column`);
            assert.equal(JSON.stringify(JSON.parse(String(cols.columns.pass[0]).trim())), maskedDoc(doc, forms), `${value} ${spelling}: stored cell`);
        }
    }
});

// --- R2: nested levels ---

test("R2 nested 2, 3 and 5 levels deep: no level holds a value, in any spelling, and every level parses", async () => {
    const heldAtEveryLevel = (text, depth, value, what) => {
        let at = text;
        for (let k = 0; k <= depth; k++) {
            assert.ok(!holds(JSON.parse(at), value), `${what}: level ${k} holds a value`);
            if (k < depth) at = JSON.parse(at);
        }
        return at;
    };
    for (const value of SERVED_VALUES) {
        const forms = await formsOf(value);
        for (const depth of [2, 3, 5]) for (const [spelling, inner] of Object.entries({
            written: JSON.stringify({ a: value }),
            escaped: `{"a":"${escaped(value)}"}`,
            "half escaped": `{"a":"${literal(value.slice(0, 2))}${escaped(value.slice(2))}"}`,
            "in a key": `{"${escaped(value)}":"a"}`,
        })) {
            let text = inner;
            for (let k = 1; k < depth; k++) text = k % 2 ? JSON.stringify(text) : `"${escaped(text)}"`;
            const out = fakeServedText(text, forms);
            const last = heldAtEveryLevel(out, depth - 1, value, `${value}, ${spelling}, ${depth}`);
            assert.equal(JSON.stringify(JSON.parse(last)), JSON.stringify(maskParsed(JSON.parse(inner), forms)), `${value}, ${spelling}, ${depth}: the last parse gives the mask of the value`);
        }
    }
});

// --- R3: cross-level overlap ---

test("R3 a value built partly raw and partly from an escape decoded at the next level, and the reverse: no fragment survives", async () => {
    const cases = {
        [VS]: [
            `{"a":"ZQ7slash\\/Value-9a"}`,            // raw, then a slash from `\/`
            `{"a":"ZQ7slash\\u002fValue-9a"}`,         // raw, then a slash from `\u002f`
            `{"a":"\\u005aQ7slash/Value-9a"}`,         // the first character from an escape, then raw
            `{"a":"${literal("ZQ7slash")}\\u002fValue-9a"}`, // raw prefix, escaped middle, raw suffix
        ],
        [VB]: [`{"a":"ZQ5back\\u005cValue-8b"}`, `{"a":"${literal("ZQ5back\\Value-8b")}"}`],
        [VQ]: [`{"a":"ZQ8quote\\u0022back\\u005cValue-8b"}`, `{"a":"${literal('ZQ8quote')}\\u0022back\\\\Value-8b"}`],
    };
    const fragments = { [VS]: ["ZQ7slash", "Value-9a"], [VB]: ["ZQ5back", "Value-8b"], [VQ]: ["ZQ8quote", "Value-8b"] };
    for (const [value, docs] of Object.entries(cases)) {
        const forms = await formsOf(value);
        for (const doc of docs) for (const wrap of [0, 1]) {
            let text = doc;
            for (let k = 0; k < wrap; k++) text = k % 2 ? JSON.stringify(text) : `"${escaped(text)}"`;
            const out = fakeServedText(text, forms);
            assert.ok(!out.includes(value) && !out.includes(literal(value)), `${doc}: a value survives`);
            for (const fragment of fragments[value]) assert.ok(!out.includes(fragment), `${doc}: the fragment ${fragment} survives`);
            let at = out;
            for (let k = 0; k < wrap; k++) at = JSON.parse(at);
            assert.equal(at, JSON.stringify(maskParsed(JSON.parse(doc), forms)), `${doc}: the masked value`);
        }
    }
});

// --- R4: values that hold a backslash and a quote ---

test("R4 values holding a backslash and a quote, in every spelling, and a value spelling another's escape: nothing leaks", async () => {
    for (const value of [VQ, VB]) {
        const forms = await formsOf(value);
        for (const doc of [
            `{"a":"${literal(value)}"}`, `{"a":"${escaped(value)}"}`, `{"a":"${literal(value).replace(/\//g, "\\/")}"}`,
            `{"a":"${escaped(value).replace(/[a-f]/g, (c) => c.toUpperCase())}"}`, `{"a":"${literal(value.slice(0, 3))}${escaped(value.slice(3))}"}`,
        ]) {
            const out = fakeServedText(doc, forms);
            assert.ok(!out.includes(value), doc);
            assert.equal(JSON.stringify(JSON.parse(out)), maskedDoc(doc, forms), doc);
        }
    }
    // One value is the other's escaped spelling: neither leaks, alone or in the same text.
    const escA = String.raw`ZQ4\u0041-Value-3d`, rawA = "ZQ4A-Value-3d";
    const forms = await formsOf(escA, rawA);
    for (const text of [`{"a":"${literal(escA)}"}`, `{"a":"${literal(rawA)}"}`, `{"a":"${literal(escA)}","b":"${literal(rawA)}"}`, `x ${escA} y ${rawA} z`]) {
        const out = fakeServedText(text, forms);
        assert.ok(!out.includes(escA) && !out.includes(rawA), text);
        if (text.startsWith("{")) {
            const parsed = JSON.parse(out).a;
            assert.ok(!holds(parsed, escA) && !holds(parsed, rawA), text);
            assert.ok(forms.map((f) => f.fake).includes(parsed), `${text}: the surviving text is one of the fakes, not ${parsed}`);
        }
    }
    // A backslash spelled as an escape is read through a chain of 1,000 of them.
    const formsV = await formsOf(VS), rest = VS.slice(1), first = VS.charCodeAt(0).toString(16).padStart(4, "0");
    for (const n of [1, 2, 1000]) {
        const text = `{"a":"\\u005c${"u005c".repeat(n - 1)}u${first}${rest}"}`;
        assert.equal(fakeServedText(text, formsV), `{"a":"${formsV[0].fake}"}`, `${n}`);
    }
});

// --- R5: containment and overlap ---

test("R5 a short form inside a longer value, two overlapping values, a value inside another's escaped spelling: all masked, each form its own fake", async () => {
    const longer = "pre" + VS + "suf-8b";
    const forms = await formsOf(VS, longer);
    const { fake: fakeShort } = forms.find((f) => f.find === VS), { fake: fakeLong } = forms.find((f) => f.find === longer);
    assert.notEqual(fakeShort, fakeLong);
    const docs = [
        `{"a":"${literal(longer)}"}`, `{"a":"${escaped(longer)}"}`, `{"a":"${escaped(VS)}","b":"${literal(longer)}"}`,
        `{"a":"${literal(longer)}","b":"${literal(VS)}"}`,
    ];
    for (const doc of docs) {
        const out = fakeServedText(doc, forms);
        assert.ok(!out.includes(VS) && !out.includes(longer), doc);
        assert.equal(JSON.stringify(JSON.parse(out)), JSON.stringify(maskParsed(JSON.parse(doc), forms)), doc);
    }
    assert.equal(JSON.parse(fakeServedText(`{"a":"${literal(longer)}"}`, forms)).a, fakeLong, "the longer value is one match");
    assert.equal(JSON.parse(fakeServedText(`{"a":"${literal(VS)}"}`, forms)).a, fakeShort, "the short value is its own");
    // Two overlapping values.
    const o1 = "abcdefgh/1", o2 = 'gh/1-xyz"9', overlap = await formsOf(o1, o2);
    for (const doc of [`{"a":"${literal(o1 + o2)}"}`, `{"k":"${escaped(o1)}${escaped(o2)}"}`]) {
        const out = fakeServedText(doc, overlap);
        assert.ok(!out.includes(o1) && !out.includes(o2), doc);
        assert.equal(JSON.stringify(JSON.parse(out)), JSON.stringify(maskParsed(JSON.parse(doc), overlap)), doc);
    }
    // A value inside another's escaped spelling.
    const slashForm = VS.replace("/", "\\/"), both = await formsOf(VS, slashForm);
    const fakesBoth = both.map((f) => f.fake);
    for (const doc of [`{"a":"${literal(VS)}"}`, `{"a":"ZQ7slash\\/Value-9a"}`, `{"a":"${literal(slashForm)}"}`]) {
        const out = fakeServedText(doc, both);
        assert.ok(!out.includes(VS) && !out.includes(slashForm), doc);
        const parsed = JSON.parse(out).a;
        assert.ok(!holds(parsed, VS) && !parsed.includes("ZQ7slash"), doc);
        assert.ok(fakesBoth.includes(parsed), `${doc}: the surviving text is one of the two fakes, not ${parsed}`);
    }
});

// --- R6: cuts, lines, non-JSON, half a surrogate ---

test("R6 every cut of a small document, JSON Lines, one line, non-JSON with escapes and half a surrogate: no throw, no value", async () => {
    const forms = await formsOf(VS);
    const text = `{"p":"${literal(VS)}","a":"${escaped(VS)}"}`;
    for (let i = 0; i <= text.length; i++) for (const tail of ["", "\\ud83d", "\\ude00\"}", "\\ud83dx"]) {
        const cut = text.slice(0, i) + tail, out = fakeServedText(cut, forms);
        assert.ok(!out.includes(VS), cut);
        assert.ok(!out.includes(escaped(VS)), cut);
    }
    const lines = `{"a":"${escaped(VS)}"}\n{"b":"${literal(VS)}"}\n`;
    const outLines = fakeServedText(lines, forms).split("\n");
    assert.equal(outLines.length, 3);
    for (const line of outLines.slice(0, 2)) assert.ok(!holds(JSON.parse(line), VS), line);
    assert.equal(JSON.parse(fakeServedText(`"${escaped(VS)}"`, forms)), forms[0].fake);
    for (const nonJson of [`x ${escaped(VS)} y "ZQ7sl\\" q`, `not json \\u005aQ7slash\\/Value-9a end`]) {
        const out = fakeServedText(nonJson, forms);
        assert.ok(!out.includes(VS) && !out.includes("ZQ7slash") && !out.includes("Value-9a"), nonJson);
    }
    const vforms = await formsOf(VE), half = "\\ud83d";
    for (const text of [`{"a":"${half}${escaped(VE)}"}`, `{"a":"${escaped(VE)}${half}"}`, `{"a":"${half}${escaped(VS)}"}`, `{"a":"${escaped(VS)}${half}"}`]) {
        const out = fakeServedText(text, forms);
        assert.ok(!out.includes(VS) && !out.includes(escaped(VS)), text);
        assert.ok(JSON.parse(out).a !== VS, text);
    }
    const halfOut = fakeServedText(`{"a":"${half}${escaped(VE)}"}`, vforms);
    assert.ok(!halfOut.includes(VE) && !halfOut.includes(escaped(VE)), "half a surrogate before a value");
    assert.ok(!String(JSON.parse(halfOut).a).includes("ZQ9emoji"), halfOut);
});

// --- R7: a text holding nothing registered keeps every byte ---

test("R7 nothing registered: every byte kept for backslashes, escapes, long numbers, repeated keys, a script line", async () => {
    const forms = await formsOf("ZQ7other-9a");
    for (const text of [
        "{ \"n\": 12345678901234567890, \"d\":1, \"d\":2,  \"e\":\"a\\/b\\u00e9\\ud83d\\ude00\" }",
        "const s = \"a\\u0062c\\n\", t = 'it\\'s \\x41';", "C:\\new\\users\\bob\\", "/\\\\\\d+\\.\\/b\\u{1F600}/u", "\\", "\\u", "\\u12", "\ufeff\"\\u0041\"",
        JSON.stringify(JSON.stringify({ a: "caf\u00e9\n\t\"q\"", b: "C:\\x" })), "\\\\\\u00e9 \\u005cu0041",
        `{"a":"${escaped("something-else-9a")}","b":"${literal("another/thing-8b")}"}`,
    ]) assert.equal(fakeServedText(text, forms), text, text);
});

// --- R8: the budget ---

test("R8 budget: past 8 times the bytes plus 16,000,000 the text is masked from the first unread escape's form back; below it masks normally", { timeout: 120000 }, async () => {
    const forms = await formsOf(VS), hex = (i) => VS.charCodeAt(i).toString(16).padStart(4, "0");
    // The budget is a number: 8 times the text's UTF-8 bytes plus 16,000,000 bytes.
    const bytes = new TextEncoder().encode("\\").length * 5_000_000, budget = 8 * bytes + 16_000_000;
    assert.equal(budget, 56_000_000);
    const started = performance.now();
    const slashes = "\\".repeat(5_000_000);
    assert.equal(fakeServedText(slashes, forms), slashes, "5 MB of backslashes keep every byte");
    const down = `\\u005c${"u005c".repeat(1_000_000)}`;
    for (const [what, i] of Object.entries({ "its first character spelled": 0, "one in the middle": 9, "its last": VS.length - 1 })) {
        const text = `{"n":"${"n".repeat(1000)}","a":"${VS.slice(0, i)}${down}u${hex(i)}${VS.slice(i + 1)}"}`, out = fakeServedText(text, forms);
        const [before, after] = [VS.slice(0, i), VS.slice(i + 1)];
        assert.ok(!before || !out.includes(before), `${what}: the part before is there`);
        assert.ok(!out.includes(after || VS), `${what}: the part after is there`);
        assert.match(out, /^\{"n":"n{500,1000}[^*]{0,8}\*+$/, `${what}: the text before it stays, and nothing after the first unread escape does`);
        assert.throws(() => JSON.parse(out), SyntaxError, `${what}: a cut text does not parse`);
    }
    // Below the budget the same spelling masks normally.
    for (const n of [1, 2, 1000]) {
        const text = `{"a":"\\u005c${"u005c".repeat(n - 1)}u${hex(0)}${VS.slice(1)}"}`;
        assert.equal(fakeServedText(text, forms), `{"a":"${forms[0].fake}"}`, `below the budget, ${n}`);
    }
    // Loose bound: the whole row finishes within 30 seconds.
    const seconds = (performance.now() - started) / 1000;
    assert.ok(seconds < 30, `took ${seconds.toFixed(1)} seconds`);
});

// --- R9: the joined call ---

test("R9 many strings in one call: a value with U+0000, an escape split across two strings, empty strings: each as alone, count kept", async () => {
    const formsNul = await formsOf(VN);
    const strings = [`"${escaped(VN)}"`, "ends in \\", "u0041", "\\ud83d", "\\ude00", literal(VN), "", `mid ${VN} end`, `{"a":"${literal(VN)}"}`];
    assert.deepEqual(fakeStrings(strings, formsNul, fakeServedText), strings.map((s) => fakeServedText(s, formsNul)), "a form holding U+0000");
    const forms = await formsOf(VS);
    const plain = ["ends in \\", "u005aQ7slash\\u002fValue-9a", "", VS, `{"a":"${escaped(VS)}"}`, "has\u0000inside", "u0041"];
    assert.deepEqual(fakeStrings(plain, forms, fakeServedText), plain.map((s) => fakeServedText(s, forms)));
    assert.equal(fakeStrings([], forms, fakeServedText).length, 0);
    // A backslash at one string's end and an escape's tail at the next string's start never join into a value.
    const pair = ["ZQ7slash/\\", "u005aQ7slash/Value-9a"];
    assert.deepEqual(fakeStrings(pair, forms, fakeServedText), pair.map((s) => fakeServedText(s, forms)));
});

// --- R10: pipes run after the mask ---

test("R10 lines, head, a field and json, grep and wc over a served text: the pipes never see the value, and counts and line numbers are the masked text's", async () => {
    const forms = await formsOf(VS), fake = forms[0].fake;
    const doc = `{"a":"${escaped(VS)}"}\n{"a":"${literal(VS)}"}\n`, row = await storeHeld(new Blob([doc]), "text", "https://data.example/r10.jsonl", "r10");
    const token = { id: "abc1234", tool: "fetch_url", kind: "text", out: "preview", t: 0, step: 1 };
    const read = (pipe) => derefWhole("r10", resolver(token, { value: row.key }), "@tool:abc1234", pipeStages(pipe), undefined, forms);
    assert.equal((await read("head -1 | .a")).value.trim(), fake);
    assert.equal((await read("head -2 | tail -1 | .a")).value.trim(), fake);
    for (const pattern of [VS, escaped(VS), "ZQ7slash"]) {
        assert.equal((await read(`grep -F -c '${pattern}'`)).value.trim(), "0", pattern);
        assert.equal((await read(`grep -F '${pattern}'`)).value.trim(), "", pattern);
    }
    assert.equal((await read("grep -F -c a")).value.trim(), "2", "both lines have the field");
    assert.deepEqual((await read("grep -n -F a")).value.trim().split("\n"), [`1:{"a":"${fake}"}`, `2:{"a":"${fake}"}`], "line numbers and lines are over the masked text");
    const masked = fakeServedText(doc, forms);
    assert.equal((await read("wc -l")).value.trim(), String(doc.split("\n").length - 1), "the line count is unchanged");
    assert.equal((await read("wc -c")).value.trim(), String(masked.length - 1), "the byte count is the masked text's");
    const outer = JSON.stringify({ body: JSON.stringify({ pass: VS }) });
    const row2 = await storeHeld(new Blob([outer]), "text", "https://data.example/r10b.json", "r10b");
    const body = await derefWhole("r10b", resolver(token, { value: row2.key }), "@tool:abc1234", pipeStages(".body"), undefined, forms);
    assert.ok(!body.value.includes(VS), ".body");
    assert.equal(new DerefText(body.value, body.meta, async () => null).json.pass, fake, "the field parsed as json");
});

// --- R11: the worlds ---

test("R11 four worlds: a nested field parses to the session's fake, and the main world's pre-read is masked too", { timeout: 60000 }, async () => {
    const URL_ = "https://data.example/r11.json";
    const esc = [...VS].map((c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`).join("");
    const BODY = JSON.stringify({ body: `{"pass":"${esc}"}`, pass: "x" });
    const SCRIPTS = {
        pipe: (id) => `const t = await ml.dereference("@tool:${id}", { pipe: ".body" }); return JSON.parse(String(t)).pass.split("").join(" ");`,
        json: (id) => `const t = await ml.dereference("@tool:${id}"); return JSON.parse(t.json.body).pass.split("").join(" ");`,
        two: (id) => `const t = await ml.dereference("@tool:${id}"); return JSON.parse(JSON.parse(String(t)).body).pass.split("").join(" ");`,
    };
    // pin: the page's own window.ml reads in the main world are not faked; the pre-reads the worker sends it are.
    const PAGE_SCRIPTS = {
        pipe: (id) => `const t = await ml.dereference("@tool:${id}", { pipe: "tail -4 | .body" }); return JSON.parse(String(t)).pass.split("").join(" ");`,
        two: (id) => `const t = String(await ml.dereference("@tool:${id}")); return JSON.parse(JSON.parse(t.slice(t.indexOf("{"))).body).pass.split("").join(" ");`,
    };
    for (const [world, path] of Object.entries({ "a survey": "readonly", "a user-script world": "userScripts", "a CDP world": "cdp", "the page's main world": "none" })) {
        const scripts = path === "none" ? PAGE_SCRIPTS : SCRIPTS;
        const { results, log } = await runOn(path, Object.values(scripts), {
            fetches: [{ url: URL_, token: "nested" }], bodies: { [URL_]: BODY }, types: { [URL_]: "application/json" },
            localExtra: { ml_secret_registry: [{ name: "DB_PASS", value: VS }] },
        });
        Object.keys(scripts).forEach((what, i) => {
            const held = (returnedValue(results[i]) ?? results[i].replace(/^[\s\S]*?value: /, "").split("\n")[0]).replace(/ /g, "");
            assert.match(held, /^"?RDCT[A-Za-z0-9]+"?$/, `${world} ${what}: ${results[i].slice(0, 300)} ${JSON.stringify(log.at(-1))}`);
            assert.equal(held.replace(/"/g, "").length, VS.length, `${world} ${what}`);
            assert.ok(!results[i].includes(VS), `${world} ${what}: the model's copy`);
        });
    }
});

// --- R12: write-back ---

test("R12 a write of the fake written for a value escaped two levels down restores the file; a file holding only the escaped spelling leaves the fake", async () => {
    const forms = await formsOf(VS), enc = new TextEncoder(), dec = new TextDecoder();
    const escText = `{"a":"${escaped(VS)}"}`;
    // The value is two levels down: a JSON text inside a JSON string.
    const written = enc.encode(fakeServedText(JSON.stringify(escText), forms)), file = enc.encode(JSON.stringify(`{"a":"${VS}"}`));
    const { parts, literal: left, restored } = resolveSlots(findSlots(written, forms), file, forms);
    assert.equal(left, 0);
    assert.equal(restored.size, 1);
    assert.equal(dec.decode(applySplice(written, file, parts)), dec.decode(file), "the file's value is restored");
    // pin: a file holding only the escaped spelling has no value slot, so the write lands as its fake.
    const fileEsc = enc.encode(escText), writtenPlain = enc.encode(fakeServedText(escText, forms));
    const pin = resolveSlots(findSlots(writtenPlain, forms), fileEsc, forms);
    assert.deepEqual([pin.parts, pin.restored.size, pin.literal], [[], 0, 1]);
    const landed = dec.decode(applySplice(writtenPlain, fileEsc, pin.parts));
    assert.equal(landed, `{"a":"${forms[0].fake}"}`);
    assert.ok(!landed.includes(VS) && !landed.includes(escaped(VS)));
});

// --- R13: ml.tasks ---

test("R13 ml.tasks wait text and a task pointer: a JSON text holding an escaped value parses to the fake, never the value", { timeout: 60000 }, async () => {
    const esc = [...VS].map((c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`).join("");
    const doc = `{"pass":"${esc}"}`, fakeRe = /^RDCT[A-Za-z0-9]+$/;
    const DETACH = `let t; try { await ml.sh.run(["ls"], { expectMs: 1 }); } catch (e) { t = e.task; } `;
    const script = `${DETACH}const r = await ml.tasks.wait(t); return [r.text, typeof r.value];`;
    for (const path of ["userScripts", "cdp"]) {
        const host = fakeNativeHost({ done: () => ({ out: doc + "\n", err: "", code: 0 }), doneDelayMs: 60 });
        const r = await runOn(path, [() => script], {
            fetches: [], configExtra: { shellEnabled: true, shellRoots: ["/w/proj"] }, onNative: host.onNative, ticks: 20000,
            localExtra: { ml_secret_registry: [{ name: "DB_PASS", value: VS }] },
        });
        assert.match(r.results[0], /^\[/, `${path}: ${r.results[0]}`);
        assert.ok(!r.results[0].includes(VS) && !r.results[0].includes("ZQ7slash") && !r.results[0].includes("Value-9a"), `${path}: the model's copy holds the value`);
        const held = JSON.parse(r.results[0].replace(/^[\s\S]*?value: /, "").split("\n")[0]);
        const quoted = /: ("(?:\\.|[^"\\])*"); stderr/.exec(held[0]);
        assert.ok(quoted, `${path}: the task's text quotes the output: ${held[0].slice(0, 300)}`);
        const parsed = JSON.parse(JSON.parse(quoted[1])).pass;
        assert.match(parsed, fakeRe, `${path}: ${held[0].slice(0, 300)}`);
        assert.equal(parsed.length, VS.length, path);
    }
    // The pointer a wait mints is read through derefWhole: the stored whole is masked by the same rule.
    const forms = await formsOf(VS), row = await storeHeld(new Blob([doc]), "text", "task t1", "r13");
    const token = { id: "abc1234", tool: "ml.tasks", kind: "text", out: doc, t: 0, step: 1 };
    const read = await derefWhole("r13", resolver(token, { value: row.key }), "@tool:abc1234", [], undefined, forms);
    assert.deepEqual(JSON.parse(read.value).pass, forms[0].fake);
    assert.ok(!fakeToken(token, forms).out.includes("ZQ7slash") && !fakeToken(token, forms).out.includes("Value-9a"));
});

// --- R14: two keys that read the same once faked ---

test("R14 an answer whose keys are two valueForms of one secret fails with the clash sentence and the wire's error text carries no value", async () => {
    const forms = await formsOf(VS), escapedForm = VS.replace("/", "\\/");
    const member = { run: () => ({ [VS]: 1, [escapedForm]: 2 }) };
    const answer = await serveWireCall({ seq: 1, call: "m", args: [], run: null }, {
        run: null, members: { m: member }, later: () => {}, isOpen: () => true,
        scrub: async (s) => (await forPage({ error: s })).error, fake: wireFake(forms),
    });
    assert.equal(answer.error?.code, "Failed");
    assert.match(answer.error.message, /two keys at its top that read the same once registered values are replaced/);
    assert.ok(!JSON.stringify(answer).includes(VS) && !JSON.stringify(answer).includes(escapedForm), JSON.stringify(answer));
    assert.ok(!answer.error.message.includes("ZQ7slash") && !answer.error.message.includes("Value-9a"), answer.error.message);
    assert.throws(() => wireFake(forms)({ [VS]: 1, [escapedForm]: 2 }), (e) => e.name === "WireError" || /two keys/.test(e.message));
});

// --- R15: a cell's text reaches code, and code can parse it ---
// guards: src/session/xlsx-mask.ts maskedSheet; src/python/table-fake.ts fakeStoredTable; src/session/files-preview-serve.ts filesPreviewServer.

test("R15 a JSON text in a sheet cell, a stored delimited table's bytes and a workbook preview: an escaped spelling never parses to the value", async () => {
    const forms = await formsOf(VS), all = spellings(VS);
    const five = { plain: all.plain, "a slash escaped": all["a slash escaped"], "every character escaped": all["every character escaped"], "half raw and half escaped": all["half raw and half escaped"], "in a key": all["in a key"] };
    const xmlText = (t) => t.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
    const leaks = { sheet: [], table: [], workbook: [] };
    for (const [spelling, doc] of Object.entries(five)) {
        const sheet = maskedSheet({ sheets: [{ name: "S" }], sheet: 0, rows: [{ n: 1, cells: [{ text: doc }] }], cut: [] }, forms);
        if (holds(JSON.parse(String(sheet.rows[0].cells[0]).trim()), VS)) leaks.sheet.push(spelling);

        const csv = new TextEncoder().encode(`pass\n"${doc.replace(/"/g, '""')}"\n`);
        const stored = await fakeStoredTable("csv", csv.buffer, forms);
        const line = new TextDecoder().decode(stored.buffer).split("\n")[1] ?? "";
        const cell = line.replace(/^"/, "").replace(/"$/, "").replace(/""/g, '"');
        if (holds(JSON.parse(cell.trim()), VS)) leaks.table.push(spelling);

        const book = xlsx(`<row r="1"><c r="A1" t="inlineStr"><is><t xml:space="preserve">${xmlText(doc)}</t></is></c></row>`);
        const rows = [{ handle: "h0", name: "book.xlsx", key: "book.xlsx", bytes: book.length, sha256: "sha", attachedMs: 1 }];
        const reader = new RangedReader({ hidden: () => false, now: () => 1, source: { attached: async () => rows, blob: async () => new Blob([book]), secretForms: async () => forms } });
        const server = filesPreviewServer({
            open: () => reader.openChannel("files", { formsOnce: true }),
            parse: (req, ms) => readWorkbook(new Uint8Array(req.bytes), req.sheet, req.over),
            forms: async () => forms,
        });
        const answer = await server.preview("r15", "attached/h0/book.xlsx", undefined, undefined);
        assert.ok(answer.ok && "table" in answer.ok, `the workbook preview: ${JSON.stringify(answer).slice(0, 200)}`);
        const shown = String(answer.ok.table.rows[0].cells[0]);
        if (holds(JSON.parse(shown.trim()), VS)) leaks.workbook.push(spelling);
    }
    assert.deepEqual(leaks, { sheet: [], table: [], workbook: [] }, JSON.stringify(leaks));
});

// --- R16: a byte seat is masked as bytes ---
// pin: a byte seat is masked as bytes
// guards: src/session/files-preview-serve.ts filesPreviewServer; src/session/ranged-reader.ts RangedReader; src/python/table-fake.ts fakeSpans.

test("R16 pin: a files preview's text and a binary table cell are byte seats: masked as bytes, the byte length kept, nothing throws", async () => {
    const forms = await formsOf(VS), all = spellings(VS);
    const two = { plain: all.plain, "a slash escaped": all["a slash escaped"] };
    for (const [spelling, doc] of Object.entries(two)) {
        const bytes = new TextEncoder().encode(doc);
        const rows = [{ handle: "h0", name: "notes.txt", key: "notes.txt", bytes: bytes.length, sha256: "sha", attachedMs: 1 }];
        const reader = new RangedReader({ hidden: () => false, now: () => 1, source: { attached: async () => rows, blob: async () => new Blob([bytes]), secretForms: async () => forms } });
        const server = filesPreviewServer({ open: () => reader.openChannel("files", { formsOnce: true }), forms: async () => forms });
        const answer = await server.preview("r16", "attached/h0/notes.txt", undefined, undefined);
        assert.ok(answer.ok && "text" in answer.ok, `the preview text: ${JSON.stringify(answer).slice(0, 200)}`);
        assert.equal(new TextEncoder().encode(answer.ok.text).length, bytes.length, `${spelling}: the preview's byte length`);
        assert.ok(!holds(JSON.parse(answer.ok.text.trim()), VS), `${spelling}: the preview text is masked`);

        const cell = bytes.slice();
        fakeSpans(cell, Uint32Array.from([0, cell.length]), 0, 1, forms, false);
        assert.equal(cell.length, bytes.length, `${spelling}: the binary cell's byte length`);
        assert.ok(!holds(JSON.parse(new TextDecoder().decode(cell).trim()), VS), `${spelling}: the binary cell is masked`);
    }
});
