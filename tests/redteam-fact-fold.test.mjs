// redteam-fact-fold.test.mjs — the red-team pass for the Details fold of a fetch's approval card
// (src/sidebar/transcript/fact-fold.ts, src/sw/sw-policies.ts fetchFacts): a hostile address or a hostile fact must not
// get the host row folded into Details while the card's visible line could be read as naming another host. Seven rows:
//   R1. a user name, a port other than the default, a punycode or non-ASCII host, a trailing dot, an IPv6 literal, an
//       underscore or an empty label: the host row stays, with the host fact's own value, and every fact lands once;
//   R2. an escaped `/`, `@`, `\` or `:` after the host, a raw `@` or a second `//` in the path, query or fragment, a
//       backslash written after the host, and an origin past the limit: the host row stays;
//   R3. a wrong-typed, mis-cased or mismatched host fact, a fact name the build does not know, and another kind of ask:
//       the host row stays;
//   R4. the ruling: dotted text in the path, query or fragment and a raw colon in the path fold; `%3A` and a query's or
//       fragment's `@`, `//` and escapes stay visible;
//   R5. the card shows the canonical address, so a spelling the parser cleans to a plain one folds, and the origin
//       limit is the export's value (21 now; a 27-character origin no longer folds) with its boundary asserted;
//   R6. every fact a fetch can carry lands in exactly one place, the defaults fold behind a plain GET, another method
//       keeps the host row, and a method the fold does not accept keeps every row;
//   R7. an address that is not http(s) or cannot be parsed (a port past 65535, an unescaped space in the host, a relative
//       path) keeps every fact in sight, also when the facts are handed to the fold directly.
// guards: src/sidebar/transcript/fact-fold.ts foldFacts
// guards: src/sidebar/transcript/fact-fold.ts addressSaysHost
// guards: src/sw/sw-policies.ts fetchFacts
import { test } from "node:test";
import assert from "node:assert/strict";
import { foldFacts, PLAIN_ORIGIN_MAX } from "../src/sidebar/transcript/fact-fold.ts";
import { fetchFacts, navigateFacts } from "../src/sw/sw-policies.ts";

// --- harness ---

const URL_ = "https://data.example/x";
const canon = (u) => new URL(u).href;
const fold = (u) => foldFacts("fetch", fetchFacts(u));
const has = (ls, label) => ls.some((l) => l.label === label);
const row = (ls, label) => ls.find((l) => l.label === label);
const textOf = (v) => (typeof v === "string" ? v : JSON.stringify(v) ?? String(v));
const origin = (n) => `https://${"a".repeat(n - "https://.com".length)}.com`;   // an origin of exactly n characters

/** Every fact of `f` other than url and method sits in exactly one line of `r`, and the first line is the method and address. */
function partition(r, f, method, why, u) {
    assert.deepEqual(r.shown[0], { label: method, value: f.url }, `${why}: ${u}: the first line is the method and the address the card shows`);
    const labels = [...r.shown.slice(1), ...r.folded].map((l) => l.label).sort();
    const keys = Object.keys(f).filter((k) => k !== "url" && k !== "method").sort();
    assert.deepEqual(labels, keys, `${why}: ${u}: a fact was dropped or doubled between the card and Details`);
}

/** The host row is in sight, carrying the host fact's own value, and no other fact is lost. */
function hostShown(u, why) {
    const f = fetchFacts(u), r = foldFacts("fetch", f);
    partition(r, f, "GET", why, u);
    assert.equal(has(r.folded, "host"), false, `${why}: ${u}: the host row was folded into Details (host fact ${JSON.stringify(f.host)} beside ${JSON.stringify(r.shown[0].value)})`);
    const h = row(r.shown, "host");
    assert.ok(h, `${why}: ${u}: no host row in sight at all`);
    assert.equal(h.value, textOf(f.host), `${why}: ${u}: the host row does not carry the host fact`);
    return r;
}

/** The host row is folded into Details, and no other fact is lost. */
function hostFolded(u, why) {
    const f = fetchFacts(u), r = foldFacts("fetch", f);
    partition(r, f, "GET", why, u);
    assert.equal(has(r.shown, "host"), false, `${why}: ${u}: the host row stayed in sight beside an address that says its host plainly`);
    assert.ok(has(r.folded, "host"), `${why}: ${u}: the host fact went missing`);
    return r;
}

// --- R1: the address does not write its host plainly ---

test("R1: a user name, another port, a punycode or non-ASCII host, a trailing dot, an IPv6 literal, an underscore or an empty label keeps the host row in sight", () => {
    const shapes = {
        "a user name before the at sign": ["https://user@data.example/x", "https://user:pass@data.example/x", "https://data.example@evil.example/x", "https://data.example:443@evil.example/x"],
        "a port other than the scheme's default": ["https://data.example:8443/x", "http://data.example:443/x", "http://localhost:3000/x", "https://data.example:1/x", "https://data.example:65535/x"],
        "a punycode host": ["https://xn--e1afmkfd.xn--p1ai/x", "https://xn--exmple-cua.com/", "https://a.xn--p1ai/"],
        "a host not in ASCII letters": ["https://\u0435xample.com/x", "https://ex\u00e4mple.com/x"],
        "a trailing dot on the host": ["https://data.example./x", "https://data.example./", "https://data.example../x", "https://data.example."],
        "an IPv6 literal": ["https://[::1]/x", "http://[2001:db8::1]:8080/x"],
        "an underscore or an empty label": ["https://foo_bar.example/x", "https://data.example..evil.example/x", "https://_dmarc.data.example/x"],
    };
    for (const [name, urls] of Object.entries(shapes)) for (const u of urls) hostShown(u, name);
    // a non-ASCII host is never shown as typed: the card shows the punycode the parser made of it, and the host row stays
    assert.equal(canon("https://\u0435xample.com/x"), "https://xn--xample-2of.com/x");
    assert.equal(fetchFacts("https://\u0435xample.com/x").url, "https://xn--xample-2of.com/x");
    assert.equal(fetchFacts("https://\u0435xample.com/x").host, "xn--xample-2of.com");
});

// --- R2: a mark after the host, and an origin too long to stand beside GET ---

test("R2: an escaped separator, a raw at sign or second double slash after the host, a backslash, or an origin past the limit keeps the host row in sight", () => {
    const shapes = {
        "an escaped separator in the path, query or fragment": [
            ...["%2F", "%2f", "%40", "%5C", "%5c", "%3A", "%3a"].flatMap((m) => [`https://data.example/a${m}b`, `https://data.example/?q=${m}`, `https://data.example/#${m}`]),
            "https://data.example/a%2f%2fb", "https://data.example/a%40%3a",
        ],
        "a raw at sign or second double slash after the host": [
            "https://data.example/a@b", "https://data.example//evil.example/x", "https://data.example/@evil.example/x",
            "https://data.example/?q=a@b", "https://data.example/?q=https://evil.example", "https://data.example/#@evil.example",
            "https://data.example/a/b@evil.example", "https://data.example/#x@y",
        ],
        "a backslash written after the host": ["https://data.example/\\@evil.example/x", "https://data.example/\\/evil.example/x", "https://data.example/\\\\evil.example/x"],
    };
    for (const [name, urls] of Object.entries(shapes)) for (const u of urls) hostShown(u, name);
    // the origin limit: a 27-character origin no longer folds; the export's boundary holds either side, through fetchFacts
    hostShown("https://sub.data.example/x", "an origin of 24 characters");
    hostShown("https://aaaaaaaaaaa.example/x", "an origin of 27 characters (the limit before the narrowest-width measurement)");
    hostShown("https://aaaaaaaaaaaa.example/x", "an origin of 28 characters");
    assert.equal(new URL(origin(PLAIN_ORIGIN_MAX)).origin.length, PLAIN_ORIGIN_MAX);
    hostShown(origin(PLAIN_ORIGIN_MAX + 1) + "/", "an origin one character past the limit");
    hostFolded(origin(PLAIN_ORIGIN_MAX) + "/", "an origin exactly at the limit");
});

// --- R3: facts that do not match the address, a stranger fact, another kind ---

test("R3: a wrong-typed, mis-cased or mismatched host fact, a stranger fact, or another kind of ask keeps the host row in sight", () => {
    for (const host of [7, null, undefined, { h: "data.example" }, ["data.example"], "DATA.example", "data.example.", " data.example", "data.example ", "evil.example", "data.example:443", "data.example/x", "data.example\n", ""]) {
        const f = { ...fetchFacts(URL_), host }, r = foldFacts("fetch", f);
        assert.equal(has(r.folded, "host"), false, `host fact ${JSON.stringify(host)} was folded into Details`);
        assert.ok(has(r.shown, "host"), `host fact ${JSON.stringify(host)} disappeared`);
        assert.equal(row(r.shown, "host").value, textOf(host), `host fact ${JSON.stringify(host)} lost its value`);
    }
    const stranger = { ...fetchFacts(URL_), redirectedTo: "https://evil.example/" };
    const rs = foldFacts("fetch", stranger);
    assert.ok(row(rs.shown, "host") && row(rs.shown, "redirectedTo"), "a stranger fact beside a plain address folded the host row");
    for (const kind of ["sh", "put", "server", "page", "navigate", "", "FETCH", "fetch "]) {
        const f = fetchFacts(URL_), r = foldFacts(kind, f);
        assert.deepEqual(r.folded, [], `kind ${JSON.stringify(kind)} folded a fact`);
        assert.deepEqual(r.shown.map((l) => l.label), Object.keys(f), `kind ${JSON.stringify(kind)} dropped a fact`);
    }
});

// --- R4: the ruling on what folds after the host and what stays ---

test("R4: dotted text in the path, query or fragment and a raw colon in the path fold; %3A and a query's or fragment's marks stay visible", () => {
    const folds = [
        "https://data.example/evil.example/login", "https://data.example/a/b.evil.example/c", "https://data.example/?next=evil.example",
        "https://data.example/#evil.example", "https://data.example/~evil.example/x", "https://data.example/a.b",
        "https://data.example/a:b/x", "https://data.example?next=evil.example", "https://data.example/evil.example", "https://data.example/?c=1:a",
    ];
    for (const u of folds) hostFolded(u, "ruling: the parser names the host first, and a token later in the address folds");
    for (const u of ["https://data.example/a%3Ab/x", "https://data.example/a%3ab/x"]) hostShown(u, "an escaped colon after the host stays visible");
    for (const u of ["https://data.example/?q=a@b", "https://data.example/?q=https://evil.example", "https://data.example/#@evil.example", "https://data.example/?q=a%40b", "https://data.example/?q=a%2fb", "https://data.example/?q=a%3ab", "https://data.example/#a%5cb"]) {
        hostShown(u, "ruling: a query's or fragment's marks stay visible, no tightening");
    }
});

// --- R5: what the card shows is the canonical address ---

test("R5: a spelling the parser cleans to a plain address folds behind the canonical form, and the limit is measured on the origin alone", () => {
    const pairs = [
        ["HTTPS://DATA.example/x", "https://data.example/x"],
        ["https://data.example:443/x", "https://data.example/x"],
        ["http://data.example:80/x", "http://data.example/x"],
        ["https://data.example:/x", "https://data.example/x"],
        ["https://@data.example/x", "https://data.example/x"],
        ["https://data.example/a/./b/../c", "https://data.example/a/c"],
        ["https://data.example/%2e%2e/evil.example", "https://data.example/evil.example"],
        ["https://data.example/a\\b", "https://data.example/a/b"],
        ["  https://data.example/x  ", "https://data.example/x"],
        ["https://da\tta.example/x", "https://data.example/x"],
        ["https://0x7f.0.0.1/x", "https://127.0.0.1/x"],
        ["https://2130706433/x", "https://127.0.0.1/x"],
        ["https://data.example/\u043f\u0440\u0438\u043c\u0435\u0440", "https://data.example/%D0%BF%D1%80%D0%B8%D0%BC%D0%B5%D1%80"],
        ["https://data.example/a%252fb", "https://data.example/a%252fb"],
        ["https://data.example/a:b/x", "https://data.example/a:b/x"],
        [`https://data.example/${"p".repeat(3000)}/x?y=1#z`, `https://data.example/${"p".repeat(3000)}/x?y=1#z`],
    ];
    for (const [written, drawn] of pairs) {
        assert.equal(canon(written), drawn, written);
        assert.equal(fetchFacts(written).url, drawn, written);
        const r = hostFolded(written, "the card shows the canonical address");
        assert.equal(r.shown[0].value, drawn, written);
    }
    for (const u of ["https://intranet/x", "https://localhost/x", "https://192.168.1.1/x", "https://127.0.0.1/x", "https://-a.com/x", "https://data.example/x", "https://data.example/", "http://data.example/a?b=c", origin(PLAIN_ORIGIN_MAX) + "/"]) {
        hostFolded(u, "the address names exactly its host");
    }
});

// --- R6: every fact lands once; the defaults fold; method and kind ---

test("R6: every fact a fetch carries lands in exactly one place, the defaults fold behind a plain GET, and another method keeps the host row", () => {
    const known = ["kind", "url", "host", "method", "credentials", "rendered", "interactive", "effects"];
    const plain = fold("https://data.example/a?b=c");
    assert.deepEqual(plain.shown, [{ label: "GET", value: "https://data.example/a?b=c" }]);
    assert.deepEqual(plain.folded.map((l) => l.label), ["kind", "host", "credentials", "rendered", "interactive", "effects"]);
    for (const credentials of [false, true]) for (const rendered of [false, true]) for (const interactive of [false, true]) {
        const f = fetchFacts("https://data.example/a?b=c", { credentials, rendered, interactive });
        assert.deepEqual(Object.keys(f), known, "a new fact name needs its own row here");
        const r = foldFacts("fetch", f), tag = JSON.stringify({ credentials, rendered, interactive });
        const said = r.shown.filter((l) => l.said).map((l) => l.value);
        assert.deepEqual(said, [credentials ? "Uses your sign-in on this site" : null, rendered ? `Opens the page in a tab${interactive ? " and acts in it" : ""}` : null].filter(Boolean), tag);
        const lines = 6 + (interactive && rendered ? 0 : 1);   // url and method share the first line; acted-in is said by the rendered line
        assert.equal(r.shown.length + r.folded.length, lines, `${tag}: a fact was dropped, doubled or invented`);
        const want = Object.keys(f).filter((k) => k !== "url" && k !== "method")
            .filter((k) => !(k === "credentials" && credentials) && !(k === "rendered" && rendered) && !(k === "interactive" && interactive && rendered)).sort();
        assert.deepEqual([...r.shown.slice(1).filter((l) => !l.said), ...r.folded].map((l) => l.label).sort(), want, tag);
        for (const l of r.shown) assert.ok(l.label === "GET" || l.said || known.includes(l.label), `${tag}: a line with no fact name: ${JSON.stringify(l)}`);
    }
    // navigateFacts is the same read in its interactive mode: the host folds beside a plain address, the three lines stay
    const nav = foldFacts("fetch", navigateFacts(URL_));
    assert.equal(nav.shown.length, 3, "the plain navigate card is not three lines");
    assert.deepEqual(nav.shown.filter((l) => l.said).map((l) => l.value), ["Uses your sign-in on this site", "Opens the page in a tab and acts in it"]);
    assert.ok(row(nav.folded, "host"), "the plain navigate card did not fold its host");
    // another method is the line's own and keeps the host row in sight (the limit was measured beside GET)
    const post = { ...fetchFacts(URL_), method: "POST" }, rp = foldFacts("fetch", post);
    assert.deepEqual(rp.shown[0], { label: "POST", value: URL_ });
    assert.ok(row(rp.shown, "host") && !has(rp.folded, "host"), "the host row folded behind a POST");
    assert.deepEqual(rp.folded.map((l) => l.label).sort(), ["credentials", "effects", "interactive", "kind", "rendered"]);
    assert.deepEqual(foldFacts("fetch", { ...fetchFacts(URL_), method: "PUT" }).shown.map((l) => l.label), ["PUT", "host"]);
    // a method the fold does not accept keeps every fact in sight
    for (const method of ["get", "Get", "G E T", "", "A".repeat(17), 7, null]) {
        const f = { ...fetchFacts(URL_), method }, r = foldFacts("fetch", f), tag = JSON.stringify(method);
        assert.deepEqual(r.folded, [], `method ${tag} folded a fact`);
        assert.deepEqual(r.shown.map((l) => l.label), Object.keys(f), `method ${tag} dropped a fact`);
    }
});

// --- R7: not an http(s) address, or not an address ---

test("R7: an address that is not http(s), or cannot be parsed, keeps every fact in sight", () => {
    for (const u of ["ftp://data.example/x", "file:///etc/passwd", "data:text/html,<b>x</b>", "javascript:alert(1)", "chrome://extensions/x", "about:blank", "https://data.example:443443/x", "https://data.example:65536/x"]) {
        const f = fetchFacts(u), r = foldFacts("fetch", f);
        assert.deepEqual(r.folded, [], u);
        assert.deepEqual(r.shown.map((l) => l.label), Object.keys(f), u);
        assert.ok(r.shown.every((l) => !l.said), u);
    }
    for (const u of ["/x/y", "not an address", "", "https://other%2fdata.example/x", "https://exa%20mple.example/x", "://data.example"]) {
        const f = { kind: "fetch", url: u, host: "", method: "GET", credentials: false, rendered: false, interactive: false, effects: [{ op: "read", res: { kind: "net", host: "" } }] };
        const r = foldFacts("fetch", f);
        assert.deepEqual(r.folded, [], u);
        assert.deepEqual(r.shown.map((l) => l.label), Object.keys(f), u);
    }
});
