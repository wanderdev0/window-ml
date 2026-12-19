// scrub-scan-reference.test.mjs — the scrubber (src/secret-registry.ts) against a frozen copy of itself: scrubAll, scrubRegistry
// and scrubBoth must give, whole, what the scan-by-indexOf version gave, over every small input and a seeded random sweep.
import { test } from "node:test";
import assert from "node:assert/strict";

const { foldCase, githubTokenSpans, GITHUB_TOKEN_PUT, SHOWN_MARKERS } = await import("../src/secret-scrub.ts");
const { registrySubs, scrubAll, scrubRegistry, scrubBoth } = await import("../src/secret-registry.ts");

// --- the reference: today's scrubber, frozen, from origin/main (src/secret-registry.ts) ---

const WRITTEN = new RegExp([/\[REDACTED(?::[A-Z0-9_]{1,40})?\]/.source, ...SHOWN_MARKERS.filter((m) => m !== "[REDACTED").map((m) => m.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))].join("|"), "g");

function refShapeHits(text, secrets, subs, tokens) {
    const written = [...text.matchAll(WRITTEN)].map((m) => [m.index, m.index + m[0].length]);
    const inMarker = (i) => {
        let lo = 0, hi = written.length;
        while (lo < hi) { const mid = (lo + hi) >> 1; if (written[mid][0] < i) lo = mid + 1; else hi = mid; }
        return lo > 0 && i < written[lo - 1][1];
    };
    const hits = [];
    if (tokens) for (const [start, end] of githubTokenSpans(text)) hits.push({ start, end, put: GITHUB_TOKEN_PUT, name: "", rank: 0 });
    let folded;
    const every = (find, ci, push) => {
        if (!find) return;
        const hay = ci ? (folded ??= foldCase(text)) : text, needle = ci ? foldCase(find) : find;
        for (let i = hay.indexOf(needle); i >= 0; i = hay.indexOf(needle, i + 1)) if (!inMarker(i)) push(i);
    };
    for (const c of secrets) every(c.find, c.ci, (i) => hits.push({ start: i, end: i + c.find.length, put: c.put, name: "", rank: 1 }));
    for (const r of subs) every(r.find, false, (i) => hits.push({ start: i, end: i + r.find.length, put: r.put, name: r.name, rank: 2 }));
    return hits;
}

function refMergeHits(hits) {
    const sorted = [...hits].sort((a, b) => a.start - b.start || b.end - a.end || a.rank - b.rank);
    const out = [];
    let cur = null;
    let puts = new Set();
    for (const h of sorted) {
        if (!cur || h.start >= cur.end) {
            cur = { start: h.start, end: h.end, writes: [h] };
            puts = new Set([h.put]);
            out.push(cur);
            continue;
        }
        if (h.end > cur.end) {
            if (!puts.has(h.put)) { cur.writes.push(h); puts.add(h.put); }
            cur.end = h.end;
        }
    }
    return out;
}

function refScrubAll(text, secrets, subs, tokens = true) {
    const counts = {};
    const cuts = [];
    const merged = refMergeHits(refShapeHits(text, secrets, subs, tokens));
    if (!merged.length) return { text, counts, tokens: 0, cuts };
    let out = "", pos = 0, tokenCount = 0;
    for (const g of merged) {
        out += text.slice(pos, g.start);
        for (const w of g.writes) {
            if (w.name && w.put === `[REDACTED:${w.name}]`) cuts.push([out.length, w.name]);
            out += w.put;
            if (w.name) counts[w.name] = (counts[w.name] ?? 0) + 1; else if (w.rank === 0) tokenCount++;
        }
        pos = g.end;
    }
    return { text: out + text.slice(pos), counts, tokens: tokenCount, cuts };
}

function refScrubRegistry(text, subs) {
    const r = refScrubAll(text, [], subs, false);
    return { text: r.text, counts: r.counts, cuts: r.cuts };
}

// --- the check every case goes through ---

/** All four comparisons of the live scrubber with the reference, whole objects, `why` naming the case. */
function same(text, secrets, subs, why) {
    const model = refScrubAll(text, secrets, subs), person = refScrubRegistry(text, subs);
    const both = scrubBoth(text, secrets, subs);
    assert.deepStrictEqual(scrubAll(text, secrets, subs), model, `scrubAll: ${why}`);
    assert.deepStrictEqual(scrubRegistry(text, subs), person, `scrubRegistry: ${why}`);
    assert.deepStrictEqual(both.model, model, `scrubBoth.model: ${why}`);
    assert.deepStrictEqual(both.person, person, `scrubBoth.person: ${why}`);
}

const cfg = (find, ci) => ({ find, put: "[CFG]", ci });
const sub = (find, name) => ({ find, put: `[REDACTED:${name}]`, name });

// --- enumerated: every combination over a small alphabet ---

/** Every string of length lo..hi over `alphabet`, in order. */
function strings(alphabet, lo, hi) {
    const out = [];
    let layer = [""];
    for (let n = 1; n <= hi; n++) {
        layer = layer.flatMap((s) => [...alphabet].map((c) => s + c));
        if (n >= lo) out.push(...layer);
    }
    if (lo === 0) out.unshift("");
    return out;
}

const FORMS = strings("ab", 1, 3);
const CFG_FORMS = [...FORMS, "A", "Ab", "bA"];
const SHORT_TEXTS = strings("abA", 0, 4);
const LONG_TEXTS = strings("abA", 5, 6);
/** The registry's form sets: one form, or two distinct ones (an ordered pair, so both listing orders are met). */
const REGISTRY_SETS = [...FORMS.map((f) => [f]), ...FORMS.flatMap((f) => FORMS.filter((g) => g !== f && (f < g || f.length !== g.length)).map((g) => [f, g]))];
const CONFIGS = [null, ...CFG_FORMS.flatMap((f) => [cfg(f, false), cfg(f, true)])];

/** Registry subs for a set of forms: explicit objects (listing order kept) or through registrySubs (longest first). */
function subsFor(forms, viaRegistry) {
    if (viaRegistry) return registrySubs(forms.map((value, i) => ({ name: `N${i + 1}`, value })));
    return forms.map((f, i) => sub(f, `N${i + 1}`));
}

let enumerated = 0;

test("enumerated: every registry set and config form over every short text", () => {
    let k = 0;
    for (const forms of REGISTRY_SETS) {
        for (const c of CONFIGS) {
            const secrets = c ? [c] : [], subs = subsFor(forms, k++ % 2 === 0);
            for (const text of SHORT_TEXTS) { same(text, secrets, subs, `forms ${JSON.stringify(forms)} config ${JSON.stringify(c)} text ${JSON.stringify(text)}`); enumerated++; }
        }
    }
});

test("enumerated: every registry set over the longer texts, the config forms taken in turn", () => {
    let k = 0;
    for (const forms of REGISTRY_SETS) {
        const c = CONFIGS[k % CONFIGS.length], secrets = c ? [c] : [], subs = subsFor(forms, k++ % 2 === 1);
        for (const text of LONG_TEXTS) { same(text, secrets, subs, `forms ${JSON.stringify(forms)} config ${JSON.stringify(c)} text ${JSON.stringify(text)}`); enumerated++; }
    }
});

test("enumerated: two config forms and one registry form, ci and not, over every short text", () => {
    for (const a of ["a", "ab", "A", "ba"]) for (const b of ["b", "ab", "aB", "bab"]) for (const ca of [false, true]) for (const cb of [false, true]) {
        for (const f of ["a", "ab", "bab", "bb"]) {
            for (const text of SHORT_TEXTS) { same(text, [cfg(a, ca), { ...cfg(b, cb), put: "[CFG2]" }], [sub(f, "N1")], `config ${a}/${ca} ${b}/${cb} form ${f} text ${JSON.stringify(text)}`); enumerated++; }
        }
    }
});

test("enumerated: the same span from config and registry, in both listing orders, ranks tie", () => {
    for (const f of FORMS) for (const ci of [false, true]) for (const text of SHORT_TEXTS) {
        same(text, [cfg(f, ci)], [sub(f, "N1")], `tie ${f} ci=${ci} text ${JSON.stringify(text)}`);
        same(text, [cfg(f, ci), cfg(f, !ci)], [sub(f, "N1"), sub(f + f, "N2")], `tie2 ${f} ci=${ci} text ${JSON.stringify(text)}`);
        enumerated += 2;
    }
});

test("enumerated: the count of cases is in the thousands, so a loop that ran nothing is caught", () => {
    assert.ok(enumerated > 100000, `only ${enumerated} enumerated cases`);
});

// --- named rows ---

test("two names sharing one form: the first listed wins in registrySubs, and each order matches the reference", () => {
    const X = "shared-secret-value";
    for (const [order, first] of [[[{ name: "A", value: X }, { name: "B", value: X }], "A"], [[{ name: "B", value: X }, { name: "A", value: X }], "B"]]) {
        const subs = registrySubs(order);
        for (const text of [`x ${X} y`, X, `${X}${X}`, "none", `a ${X} b ${JSON.stringify(X)}`]) same(text, [], subs, `order ${first} text ${JSON.stringify(text)}`);
        const r = scrubBoth(`x ${X} y`, [], subs);
        assert.equal(r.model.text, `x [REDACTED:${first}] y`);
        assert.equal(r.person.text, `x [REDACTED:${first}] y`);
        assert.deepStrictEqual(r.person.cuts, [[2, first]]);
    }
    // Raw subs listing both names for the one form: the order given decides the merged marker.
    for (const subs of [[sub(X, "A"), sub(X, "B")], [sub(X, "B"), sub(X, "A")]]) same(`x ${X} y`, [], subs, "raw subs, one form two names");
});

test("a form equal to a marker's text, and a text that already holds markers: markers are stepped over", () => {
    const marker = "[REDACTED:FOO]";
    const subsets = [
        registrySubs([{ name: "FOO", value: marker }]),
        registrySubs([{ name: "BAR", value: marker }, { name: "FOO", value: "secretvalue" }]),
        [sub("REDACTED", "N1")], [sub("[RED", "N1")], [sub(":FOO]", "N1")], [sub("FOO", "N2"), sub("[REDACTED:FOO]", "N1")],
        [sub("[a GitHub token]", "N1")], [sub("[REDACTED]", "N1")], [sub("ED:F", "N1")],
    ];
    const texts = [marker, `a${marker}b`, `${marker}${marker}`, "[REDACTED]", "[REDACTED", "[REDACTED:", "x [REDACTED:FOO] [REDACTED:FOO", GITHUB_TOKEN_PUT, `${GITHUB_TOKEN_PUT}[REDACTED:FOO]`, ...SHOWN_MARKERS.map((m) => `<${m}>`), "secretvalue [REDACTED:FOO] secretvalue", "REDACTED:FOO]"];
    for (const s of subsets) for (const t of texts) for (const c of [[], [cfg("FOO", false)], [cfg("redacted", true)]]) same(t, c, s, `subs ${JSON.stringify(s)} text ${JSON.stringify(t)} cfg ${JSON.stringify(c)}`);
});

test("surrogate pairs at a match edge", () => {
    const E = "😀", F = "🎉";
    const forms = [E, E + "x", "x" + E, E + F, "\ud83d", "\ude00", "x\ud83d", "\ude00x", `${E}${E}`];
    const texts = [E, `x${E}`, `${E}x`, `${E}${F}`, `${F}${E}`, `a${E}${E}b`, "\ud83d", "\ude00", `\ud83dx`, `x\ude00`, `x${E}x${E}`, `${E}\ud83d${F}`];
    for (const f of forms) for (const t of texts) {
        same(t, [], [sub(f, "N1")], `raw form ${JSON.stringify(f)} text ${JSON.stringify(t)}`);
        same(t, [cfg(f, true)], [sub(E, "N2")], `ci cfg ${JSON.stringify(f)} text ${JSON.stringify(t)}`);
    }
    for (const v of [E.repeat(4), `${E}secret${E}`, `key${E}${F}value`]) {
        const subs = registrySubs([{ name: "EMO", value: v }]);
        for (const t of [v, `p${v}q`, v.slice(0, 3), v.slice(1), `${v}${v.slice(0, 2)}`, `${v.slice(0, v.length - 1)}`]) same(t, [], subs, `value ${JSON.stringify(v)} text ${JSON.stringify(t)}`);
    }
});

test("foldCase: İ and ß in a ci config form, and the characters that fold alike", () => {
    const forms = ["İ", "i", "ß", "SS", "ss", "ı", "I", "ς", "σ", "Σ", "K", "K", "k", "İß", "xİy", "ßß"];
    const texts = ["İ", "i̇", "i", "I", "ß", "SS", "ss", "ẞ", "ı", "ς", "σ", "Σ", "K", "K", "k", "aİb", "İİ", "xİyİ", "aßb ssb SSb", "İßİß", "xİyxiy", "ßß ss"];
    for (const f of forms) for (const ci of [true, false]) for (const t of texts) {
        same(t, [cfg(f, ci)], [], `cfg ${JSON.stringify(f)} ci=${ci} text ${JSON.stringify(t)}`);
        same(t, [cfg(f, ci)], [sub(f, "N1")], `cfg+sub ${JSON.stringify(f)} ci=${ci} text ${JSON.stringify(t)}`);
        same(t, [cfg(f, ci), cfg(t, ci)], [sub("b", "N1")], `cfg+cfg ${JSON.stringify(f)} ${JSON.stringify(t)}`);
    }
});

test("a GitHub-token-shaped run overlapping a registered form", () => {
    const body = "A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q7r8";
    const tok = `ghp_${body}`;
    const pat = `github_pat_${"x".repeat(30)}`;
    const subs = [sub("ghp_A1b2", "N1"), sub(body.slice(10, 20), "N2"), sub(body.slice(-4) + "zz", "N3"), sub("zz", "N4"), sub("x ghp_", "N5")];
    const texts = [tok, `x ${tok} y`, `${tok}zz`, `zz${tok}`, `${tok}${tok}`, `ghp_${body}ghp_${body}`, `${pat} ${tok}`, `xghp_A1b2C3`, `${tok.slice(0, 20)}zz${tok.slice(20)}`, `a${pat}b`, `ghp_short ${tok}`, `${tok.slice(0, -1)}`, `github_pat_${tok}`, `ghp_ghp_${body}`];
    for (const t of texts) for (const s of [subs, subs.slice(0, 2), subs.slice(2), []]) for (const c of [[], [cfg("ghp_", true)], [cfg(body.slice(5, 9), false)], [cfg("GHP_A1B2", true)]]) same(t, c, s, `text ${JSON.stringify(t)}`);
    const withRegistry = registrySubs([{ name: "GH", value: tok }]);
    for (const t of [tok, `a${tok}b`, `${tok}${tok}`, `${tok.slice(0, 20)}${tok.slice(0, 20)}`]) same(t, [], withRegistry, `registered token ${JSON.stringify(t)}`);
});

// --- seeded random: overlapping forms planted in noisy text ---

/** A small seeded generator, uniform in [0, 1). */
function mulberry32(seed) {
    let a = seed >>> 0;
    return () => {
        a = (a + 0x6d2b79f5) >>> 0;
        let t = a;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

const SEEDS = Number(process.env.SCRUB_SCAN_SEEDS || 200);
const ALPHABET = ["[", "]", ":", "R", "E", "D", "A", "C", "T", "_", "a", "b", "c", "d", "e", "g", "h", "p", "x", "😀"];
const PIECES = ["[REDACTED:", "]", "[REDACTED]", "REDACTED", "[a GitHub token]", "ghp_", "github_pat_", "ghp_" + "A1b2C3d4E5".repeat(4), "😀"];

for (let seed = 1; seed <= SEEDS; seed++) {
    test(`random: seed ${seed}`, () => {
        const rnd = mulberry32(seed);
        const int = (n) => Math.floor(rnd() * n);
        const pick = (xs) => xs[int(xs.length)];
        const word = (lo, hi) => Array.from({ length: lo + int(hi - lo + 1) }, () => pick(ALPHABET)).join("");
        for (let round = 0; round < 6; round++) {
            const forms = [];
            for (let i = 0, n = 1 + int(4); i < n; i++) {
                // Overlap on purpose: a form made of a piece of a form already planted, or of a marker's text.
                const r = rnd();
                if (forms.length && r < 0.4) { const g = pick(forms), a = int(g.length); forms.push(g.slice(a, a + 1 + int(g.length - a)) + (rnd() < 0.5 ? word(0, 2) : "")); }
                else if (r < 0.5) forms.push(pick(PIECES));
                else forms.push(word(1, 6));
            }
            let text = "";
            while (text.length < 80 + int(220)) {
                const r = rnd();
                text += r < 0.35 ? pick(forms) : r < 0.5 ? pick(PIECES) : r < 0.6 ? pick(forms).toUpperCase() : word(1, 8);
            }
            text = text.slice(0, 300);
            const subs = rnd() < 0.5 || !forms.every((f) => f.isWellFormed()) ? forms.map((f, i) => sub(f, `N${1 + (i % 3)}`)) : registrySubs(forms.map((value, i) => ({ name: `N${1 + (i % 3)}`, value })));
            const secrets = [];
            for (let i = 0, n = int(3); i < n; i++) secrets.push({ find: rnd() < 0.5 ? pick(forms) : word(1, 4), put: `[CFG${i}]`, ci: rnd() < 0.5 });
            same(text, secrets, subs, `seed ${seed} round ${round}`);
        }
    });
}
