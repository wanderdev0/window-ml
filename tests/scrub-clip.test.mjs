// scrub-clip.test.mjs — the one helper that pairs "scrub" with "clip" (secret-registry.ts `scrubClip`): a clip of N
// characters scrubs only a window around its cut, never the whole text, and never leaves a fragment of a secret.
//
// The rule (clip-before-scrub plan, slice A): verdicts are taken on raw[0, E), E = min(M, N + W), W one less than the
// longest thing any matcher can match (`margin`). The raw cut D = min(N, M) moves back to the start of any merged hit
// group that contains it. raw[0, D) is scrubbed, then cut again at N scrubbed characters, before a marker (a whole
// group) the cut would land in. The kept raw span [0, R) is what the note counts and what the record names. A tail clip
// is the mirror.
import { test } from "node:test";
import assert from "node:assert/strict";
import { scrubClip, scrubClipEnds, margin, entryRefusal, registrySubs, valueForms, REGISTRY_FORM_MAX, REGISTRY_MAX_VALUE, REGISTRY_MIN_VALUE } from "../src/secret-registry.ts";
import { GITHUB_TOKEN_SHAPES } from "../src/secret-scrub.ts";

/** A value made of characters no marker, filler or note holds, so any of them in an output is a fragment. */
const ODD = "#$%&*()!~@^";
const oddValue = (len, seed = 0) => Array.from({ length: len }, (_, i) => ODD[(i + seed) % ODD.length]).join("");
const reg = (...entries) => registrySubs(entries.map(([name, value]) => ({ name, value })));
/** Whether a text holds any character of a value built by `oddValue`. */
const leaks = (text) => [...text].some((c) => ODD.includes(c));
/** The text with every whole marker taken out: what is left must be filler. */
const unmarked = (text) => text.replace(/\[REDACTED(?::[A-Z0-9_]{1,40})?\]|\[api key\]|\[server\]/g, "");
/** Every "[" in the text opens a whole marker: no cut landed inside one. */
const markersWhole = (text) => { for (let i = text.indexOf("["); i >= 0; i = text.indexOf("[", i + 1)) if (!/^\[REDACTED(?::[A-Z0-9_]{1,40})?\]/.test(text.slice(i))) return false; return true; };

// --- the head clip: a value at every offset across the cut leaves no fragment, and the kept span is exact ---

test("scrubClip head: a value at every offset from N - len to N + 1 leaves no character of it, keeps <= N, and R is the raw end of what is kept", () => {
    const N = 120, L = 20, V = oddValue(L), subs = reg(["SEC", V]);
    for (let k = N - L - 1; k <= N + 1; k++) {
        const raw = `${"a".repeat(k)}${V}${"b".repeat(300)}`;
        const r = scrubClip(raw, N, "head", [], subs);
        assert.ok(!leaks(r.text), `k=${k}: no fragment: ${JSON.stringify(r.text)}`);
        assert.ok(r.text.length <= N, `k=${k}: at most N chars, got ${r.text.length}`);
        assert.ok(markersWhole(r.text), `k=${k}: no cut inside a marker: ${JSON.stringify(r.text)}`);
        assert.equal(r.from, 0, `k=${k}: a head keeps from 0`);
        assert.equal(r.whole, raw.length, `k=${k}: M is the raw length`);
        // What is kept is exactly the scrub of raw[0, R): R is where the kept text stops in raw characters.
        const kept = raw.slice(0, r.to);
        const marker = "[REDACTED:SEC]";
        const expect = kept.includes(V) ? kept.replace(V, marker) : kept;
        assert.equal(r.text, expect, `k=${k}: the kept text is raw[0, R) scrubbed (R=${r.to})`);
        // Straddling N, the value is dropped and R stops at its start; otherwise R is N (the marker is shorter than the
        // value, so a value wholly before N always fits after the scrub).
        const straddles = k < N && k + L > N;
        assert.equal(r.to, straddles ? k : N, `k=${k}: R`);
        assert.equal(r.text, k + L <= N ? `${"a".repeat(k)}${marker}${"b".repeat(N - k - L)}` : "a".repeat(Math.min(k, N)), `k=${k}: the text`);
        assert.deepEqual(r.counts, r.text.includes(marker) ? { SEC: 1 } : {}, `k=${k}: the record names only what the kept text shows`);
    }
});

test("scrubClip head: markers shorter than their values pull no unscrubbed text forward (ten 512-char values back to back, the tenth cut by the window)", () => {
    // N falls inside the third value: the first two are kept as markers, the third is dropped whole, and nothing past it
    // is pulled forward into the room the two short markers left.
    const N = 1100, values = Array.from({ length: 10 }, (_, i) => [`V${i}`, oddValue(REGISTRY_MAX_VALUE, i)]);
    const subs = reg(...values);
    const raw = values.map(([, v]) => v).join("") + "z".repeat(20_000);
    const r = scrubClip(raw, N, "head", [], subs);
    assert.ok(!leaks(r.text), `no fragment of any value: ${JSON.stringify(r.text.slice(0, 200))}`);
    assert.equal(r.text, "[REDACTED:V0][REDACTED:V1]");
    assert.equal(r.to, 2 * REGISTRY_MAX_VALUE, "R stops at the third value's start");
    assert.deepEqual(r.counts, { V0: 1, V1: 1 });
});

test("scrubClip head: a chain of glued GitHub tokens across the window is dropped whole, never shown in part", () => {
    const N = 200;
    const token = (i) => `ghp_${String(i).padStart(4, "0")}${"A".repeat(32)}`;
    const chain = Array.from({ length: 400 }, (_, i) => token(i)).join("");
    const raw = `${".".repeat(150)}${chain}${".".repeat(100)}`;
    const r = scrubClip(raw, N, "head", [], []);
    assert.ok(/^[.]*$/.test(unmarked(r.text)), `nothing of the chain shows: ${JSON.stringify(r.text)}`);
    assert.ok(r.text.length <= N);
    assert.equal(r.to, 150, "R stops at the chain's start");
});

test("scrubClip head: repeated minimum-length values with 40-char names keep the output at most N (markers longer than their values)", () => {
    const name = "N".repeat(40), V = oddValue(REGISTRY_MIN_VALUE);
    for (const N of [51, 52, 100, 500, 12_000]) {
        const raw = V.repeat(Math.ceil((N * 2) / REGISTRY_MIN_VALUE));
        const r = scrubClip(raw, N, "head", [], reg([name, V]));
        const marker = `[REDACTED:${name}]`;
        const shown = Math.floor(N / marker.length);
        assert.ok(r.text.length <= N, `N=${N}: ${r.text.length} chars`);
        assert.equal(r.text, marker.repeat(shown), `N=${N}: whole markers only`);
        assert.equal(r.to, shown * REGISTRY_MIN_VALUE, `N=${N}: R covers the values whose markers are kept`);
        assert.deepEqual(r.counts, shown ? { [name]: shown } : {}, `N=${N}: the record counts the kept markers only`);
    }
});

test("scrubClip head: with N anywhere across one marker's span, the cut lands before the marker, never inside it", () => {
    // An 8-char value under a 14-char marker: the raw cut keeps it whole from N = 18, and the second cut, in scrubbed
    // characters, is what keeps the marker out until it fits (N = 24).
    const V = oddValue(REGISTRY_MIN_VALUE), marker = "[REDACTED:SEC]", pre = "a".repeat(10);
    const raw = `${pre}${V}${"b".repeat(100)}`;
    for (let N = pre.length; N <= pre.length + marker.length + 2; N++) {
        const r = scrubClip(raw, N, "head", [], reg(["SEC", V]));
        assert.ok(markersWhole(r.text), `N=${N}: ${JSON.stringify(r.text)}`);
        assert.ok(!leaks(r.text), `N=${N}: no fragment`);
        if (N < pre.length + marker.length) { assert.equal(r.text, pre, `N=${N}: the marker does not fit, the cut is before it`); assert.equal(r.to, pre.length); }
        else assert.ok(r.text.startsWith(`${pre}${marker}`), `N=${N}: the marker fits`);
    }
});

test("scrubClip head: a group of overlapping hits that writes several markers is kept whole or cut before whole", () => {
    // Two registered values overlapping: ONE merged group, two markers.
    const A = "#$%&*()!", B = "*()!~@^#";
    const raw = `aaaa#$%&*()!~@^#${"b".repeat(60)}`;
    const subs = reg(["AA", A], ["BB", B]);
    for (let N = 4; N <= 40; N++) {
        const r = scrubClip(raw, N, "head", [], subs);
        assert.ok(!leaks(r.text), `N=${N}: ${JSON.stringify(r.text)}`);
        assert.ok(r.text === "aaaa" || r.text.startsWith("aaaa[REDACTED:AA][REDACTED:BB]"), `N=${N}: whole group or none: ${JSON.stringify(r.text)}`);
    }
});

// --- the tail clip: the mirror, with the lookbehind a token's shape needs ---

test("scrubClip tail: a value at every offset across M - N leaves no character of it, keeps <= N, and [from, M) is exact", () => {
    const N = 120, L = 20, V = oddValue(L), subs = reg(["SEC", V]);
    for (let k = 0; k <= L + 1; k++) {
        const raw = `${"b".repeat(300)}${V}${"a".repeat(N - k)}`;
        const r = scrubClip(raw, N, "tail", [], subs);
        assert.ok(!leaks(r.text), `k=${k}: no fragment: ${JSON.stringify(r.text)}`);
        assert.ok(r.text.length <= N, `k=${k}: ${r.text.length}`);
        assert.ok(markersWhole(r.text), `k=${k}: no cut inside a marker`);
        assert.equal(r.to, raw.length, `k=${k}: a tail keeps to M`);
        const kept = raw.slice(r.from);
        assert.equal(r.text, kept.includes(V) ? kept.replace(V, "[REDACTED:SEC]") : kept, `k=${k}: the kept text is raw[from, M) scrubbed (from=${r.from})`);
    }
});

test("scrubClip tail: a GitHub token whose prefix lies before the tail's start is still matched (the lookbehind is read)", () => {
    const N = 50;
    const token = `ghp_${"A".repeat(36)}`;
    const raw = `${".".repeat(400)}${token}${".".repeat(N - 30)}`;
    const r = scrubClip(raw, N, "tail", [], []);
    assert.ok(/^[.]*$/.test(unmarked(r.text)), `no part of the token shows: ${JSON.stringify(r.text)}`);
});

// --- head and tail of one text ---

test("scrubClipEnds: a value across either cut leaves no fragment; when the two windows meet the whole text is scrubbed", () => {
    const V = oddValue(20), subs = reg(["SEC", V]);
    for (const k of [40, 50, 55, 60]) {
        const raw = `${"a".repeat(k)}${V}${"b".repeat(2 * REGISTRY_FORM_MAX + 1_000)}${V}${"c".repeat(k)}`;   // past 2W: two ends
        const r = scrubClipEnds(raw, 60, 60, [], subs);
        assert.ok("head" in r, "two ends");
        assert.ok(!leaks(r.head.text) && !leaks(r.tail.text), `k=${k}: ${JSON.stringify([r.head.text, r.tail.text])}`);
    }
    const small = `${"a".repeat(10)}${V}${"b".repeat(10)}`;
    const w = scrubClipEnds(small, 60, 60, [], subs);
    assert.ok("whole" in w, "the windows meet: one scrub of the whole text");
    assert.equal(w.whole.text, `${"a".repeat(10)}[REDACTED:SEC]${"b".repeat(10)}`);
});

// --- W, and the read it bounds ---

test("W's parts are pinned: every encoding class at the full 512 code points has its longest form within REGISTRY_FORM_MAX, and the astral class reaches it", () => {
    // entryRefusal counts code points, so each class is taken at REGISTRY_MAX_VALUE of them: ASCII, 2-byte, 3-byte BMP,
    // U+2028 (escaped in JSON), astral (a surrogate pair, 4 UTF-8 bytes) and U+10FFFF, the last code point.
    const classes = { ascii: "a", ascii_escaped: "\"", two_byte: "é", three_byte: "一", line_separator: "\u2028", astral: "😀", last: "\u{10FFFF}" };
    const longest = {};
    for (const [cls, ch] of Object.entries(classes)) {
        const v = ch.repeat(REGISTRY_MAX_VALUE);
        assert.equal([...v].length, REGISTRY_MAX_VALUE, `${cls}: 512 code points`);
        assert.equal(entryRefusal([], { name: "X", value: v }), null, `${cls}: a person may register it`);
        longest[cls] = Math.max(...valueForms(v).map((f) => f.length));
        assert.ok(longest[cls] <= REGISTRY_FORM_MAX, `${cls}: longest form ${longest[cls]} within ${REGISTRY_FORM_MAX}`);
    }
    assert.equal(REGISTRY_FORM_MAX, 12 * REGISTRY_MAX_VALUE);
    assert.equal(Math.max(...Object.values(longest)), REGISTRY_FORM_MAX, `the bound is reached, not loose: ${JSON.stringify(longest)}`);
    const tokenMax = Math.max(...GITHUB_TOKEN_SHAPES.map((t) => t.prefix.length + t.max));
    assert.ok(margin([]) >= tokenMax, `margin covers the longest token (${tokenMax})`);
    assert.equal(margin([], [{ find: "k".repeat(9_000), put: "[api key]" }]), 9_000, "a config field longer than any form sets W at call time");
});

test("W does not depend on the registry: the read is the same with no value, a 512-char ASCII value and a 512-code-point astral one", () => {
    const raw = "a".repeat(100_000);
    const reads = [[], reg(["A", "b".repeat(REGISTRY_MAX_VALUE)]), reg(["S", "😀".repeat(REGISTRY_MAX_VALUE)])].map((subs) => [scrubClip(raw, 500, "head", [], subs).read, scrubClip(raw, 500, "tail", [], subs).read]);
    assert.deepEqual(reads[0], [[0, 500 + REGISTRY_FORM_MAX - 1], [raw.length - 500 - REGISTRY_FORM_MAX + 1, raw.length]], "the floor sets W");
    assert.deepEqual(reads[1], reads[0], "a 512-char ASCII value");
    assert.deepEqual(reads[2], reads[0], "a 512-code-point astral value");
});

test("scrubClip: a stored entry over the cap (registrySubs does not recheck), across the cut, leaves no fragment", () => {
    const V = oddValue(REGISTRY_FORM_MAX + 1_000), subs = reg(["OLD", V]);
    for (const side of ["head", "tail"]) {
        const raw = side === "head" ? `${"a".repeat(400)}${V}${"b".repeat(20_000)}` : `${"b".repeat(20_000)}${V}${"a".repeat(400)}`;
        const r = scrubClip(raw, 500, side, [], subs);
        assert.ok(!leaks(r.text), `${side}: ${JSON.stringify(r.text.slice(0, 80))}`);
        assert.ok(r.text.length <= 500);
    }
    const ends = scrubClipEnds(`${"a".repeat(400)}${V}${"b".repeat(40_000)}${V}${"a".repeat(400)}`, 500, 500, [], subs);
    assert.ok("head" in ends && !leaks(ends.head.text) && !leaks(ends.tail.text), "head and tail");
});

test("scrubClip: a config field longer than any registered form, across the cut, leaves no fragment", () => {
    const key = `K${oddValue(8_999)}`;
    const raw = `${"a".repeat(480)}${key}${"b".repeat(100)}`;
    const r = scrubClip(raw, 500, "head", [{ find: key, put: "[api key]" }], []);
    assert.ok(!leaks(r.text), JSON.stringify(r.text));
    assert.equal(r.text, "a".repeat(480));
});

test("scrubClip reads a bounded window of a text over 1M: [0, N + W) for a head, [M - N - W, M) for a tail", () => {
    const V = oddValue(40), subs = reg(["SEC", V]);
    const raw = `${"a".repeat(2_000_000)}${V}`;
    const W = Math.max(REGISTRY_FORM_MAX, margin(subs)) - 1;
    const h = scrubClip(raw, 500, "head", [], subs);
    assert.deepEqual(h.read, [0, 500 + W], "the head read");
    const t = scrubClip(raw, 500, "tail", [], subs);
    assert.deepEqual(t.read, [raw.length - 500 - W, raw.length], "the tail read");
    assert.ok(!leaks(t.text) && t.text.endsWith("[REDACTED:SEC]"), "the tail's value is cut whole");
});

test("scrubClip: nothing to cut and nothing over N is the text as it was", () => {
    const r = scrubClip("plain text", 500, "head", [], reg(["SEC", oddValue(20)]));
    assert.deepEqual({ text: r.text, from: r.from, to: r.to, whole: r.whole, counts: r.counts }, { text: "plain text", from: 0, to: 10, whole: 10, counts: {} });
});
