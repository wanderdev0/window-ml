// files-preview-refusal.test.mjs — what `previewRefusal` keeps of a server's refusal: one fixed PREVIEW_SENTENCE, never
// the words a reader added (ruled 2026-12-21: a message that names no sentence answers the kind's default).
import { test } from "node:test";
import assert from "node:assert/strict";

import { previewRefusal, wholeUtf8Length } from "../src/session/files-preview-serve.ts";
import { PREVIEW_SENTENCE } from "../src/session/files-preview.ts";

const SENTENCES = Object.values(PREVIEW_SENTENCE);
const PATH = "attached/h7/payroll-2026.csv";
const NAME = "stored-q3-salaries.csv";

// --- the refusal's text ---

test("previewRefusal: a message matching no sentence, holding a path, a stored name and a size, answers the kind's fixed sentence and none of them", () => {
    for (const fail of ["invalid", "not-found", "forbidden", "unsupported", "failed", "unavailable", "weird"]) {
        const r = previewRefusal(fail, `ENOENT: open '/files/${PATH}' (${NAME}, 48213 bytes)`);
        assert.ok(SENTENCES.includes(r.message), `${fail}: ${JSON.stringify(r)}`);
        const text = JSON.stringify(r);
        for (const leak of [PATH, NAME, "48213"]) assert.equal(text.includes(leak), false, `${fail}: ${leak} in ${text}`);
    }
});

test("previewRefusal: a fixed sentence the reader followed with its own words keeps the sentence and drops the words", () => {
    assert.deepEqual(previewRefusal("invalid", `${PREVIEW_SENTENCE.notAFile} ${PATH}`), { fail: "invalid", message: PREVIEW_SENTENCE.notAFile });
    // Joined with no space, it is not the sentence: the kind's default stands.
    assert.deepEqual(previewRefusal("invalid", `${PREVIEW_SENTENCE.notAFile}${PATH}`), { fail: "invalid", message: PREVIEW_SENTENCE.path });
    // Another kind's sentence is not this kind's.
    assert.deepEqual(previewRefusal("forbidden", `${PREVIEW_SENTENCE.noSuchFile} ${PATH}`), { fail: "forbidden", message: PREVIEW_SENTENCE.hidden });
});

// --- the cut inside a character ---

test("wholeUtf8Length: an incomplete trailing sequence is dropped, a complete one and plain ASCII are kept", () => {
    const enc = (s) => new TextEncoder().encode(s);
    const euro = enc("a€");                                   // 61 e2 82 ac
    assert.equal(wholeUtf8Length(euro), 4);
    assert.equal(wholeUtf8Length(euro.subarray(0, 3)), 1);
    assert.equal(wholeUtf8Length(euro.subarray(0, 2)), 1);
    const four = enc("😀");                                   // f0 9f 98 80
    assert.equal(wholeUtf8Length(four.subarray(0, 3)), 0);
    assert.equal(wholeUtf8Length(four), 4);
    assert.equal(wholeUtf8Length(enc("abc")), 3);
    assert.equal(wholeUtf8Length(new Uint8Array(0)), 0);
});
