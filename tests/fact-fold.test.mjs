// Which facts of a fetch's card stay in sight and which its closed "Details" holds (src/sidebar/transcript/fact-fold.ts).
import { test } from "node:test";
import assert from "node:assert/strict";
import { foldFacts, addressSaysHost, PLAIN_ORIGIN_MAX } from "../src/sidebar/transcript/fact-fold.ts";
import { fetchFacts } from "../src/sw/sw-policies.ts";

const URL_ = "https://example.com/a?b=c";
const facts = (o = {}, url = URL_) => ({ ...fetchFacts(url), ...o });
const names = (ls) => ls.map((l) => l.label);
const row = (ls, label) => ls.find((l) => l.label === label);

// --- a plain read ---

test("a plain read shows one line, its method and full address, and folds the rest", () => {
    const { shown, folded } = foldFacts("fetch", facts());
    assert.deepEqual(shown, [{ label: "GET", value: URL_ }]);
    assert.deepEqual(names(folded), ["kind", "host", "credentials", "rendered", "interactive", "effects"]);
});

test("every fact a fetch can carry is named here, and none is dropped", () => {
    const known = ["kind", "url", "host", "method", "credentials", "rendered", "interactive", "effects"];
    for (const credentials of [false, true]) for (const rendered of [false, true]) for (const interactive of [false, true]) {
        const f = fetchFacts(URL_, { credentials, rendered, interactive });
        assert.deepEqual(Object.keys(f), known, "a new fact needs its own row in this file");
        const { shown, folded } = foldFacts("fetch", f), text = shown.map((l) => `${l.label} ${l.value}`).join("\n");
        assert.equal(/Uses your sign-in on this site/.test(text), credentials);
        assert.equal(/Opens the page in a tab/.test(text), rendered);
        assert.equal(/and acts in it/.test(text), rendered && interactive);
        assert.equal(!!row(shown, "interactive"), interactive && !rendered);
        for (const [k, v] of Object.entries({ credentials, rendered, interactive })) assert.equal(!!row(folded, k), !v, k);
    }
});

// --- what is not recognised stays in sight ---

test("a fact with an unknown name is a row of its own, and the host stays in sight beside it", () => {
    const { shown } = foldFacts("fetch", facts({ redirectedTo: "https://other.example/" }));
    assert.equal(row(shown, "redirectedTo").value, "https://other.example/");
    assert.equal(row(shown, "host").value, "example.com");
});

test("a body, headers, a stored secret and an effect past the read each stay in sight", () => {
    const more = {
        body: "a=1", headers: { accept: "text/html" }, secret: "a key's name",
        effects: [{ op: "read", res: { kind: "net", host: "example.com" } }, { op: "write", res: { kind: "net", host: "example.com" } }],
    };
    for (const [k, v] of Object.entries(more)) {
        const { shown, folded } = foldFacts("fetch", facts({ [k]: v }));
        assert.equal(row(shown, k)?.value, typeof v === "string" ? v : JSON.stringify(v), k);
        assert.equal(row(folded, k), undefined, k);
    }
});

test("only our own two sentences are marked as said", () => {
    const all = foldFacts("fetch", facts({ credentials: true, rendered: true, interactive: true, note: "Uses your sign-in on this site" }));
    assert.deepEqual(all.shown.filter((l) => l.said).map((l) => l.value), ["Uses your sign-in on this site", "Opens the page in a tab and acts in it"]);
    assert.deepEqual(row(all.shown, "note"), { label: "note", value: "Uses your sign-in on this site" });
    assert.ok(all.folded.every((l) => !l.said));
});

test("a fact with a value of another type stays in sight as it is", () => {
    for (const [k, v] of [["kind", "other"], ["host", 5], ["host", "other.example"], ["credentials", "yes"], ["credentials", null], ["rendered", 1], ["interactive", "false"], ["effects", "unknown"], ["effects", []], ["effects", null]]) {
        const { shown, folded } = foldFacts("fetch", facts({ [k]: v }));
        assert.equal(row(shown, k)?.value, typeof v === "string" ? v : JSON.stringify(v), k);
        assert.equal(row(folded, k), undefined, k);
    }
});

test("effects are folded only when they say no more than reading the address", () => {
    const read = { op: "read", res: { kind: "net", host: "example.com" } };
    const kept = [[read, { op: "write", res: read.res }], [{ op: "write", res: read.res }], [{ op: "read", res: { kind: "net", host: "other.example" } }], [{ ...read, more: 1 }], [{ op: "read", res: { ...read.res, more: 1 } }], [null], [{ op: "read" }]];
    for (const effects of kept) assert.ok(row(foldFacts("fetch", facts({ effects })).shown, "effects"), JSON.stringify(effects));
    assert.ok(row(foldFacts("fetch", facts({ effects: [read] })).folded, "effects"));
});

test("without a method or an address the line can be made of, every fact keeps its row", () => {
    for (const o of [{ method: undefined }, { method: 1 }, { method: "GET x" }, { url: 7 }, { url: "not an address" }, { url: "file:///etc/hosts" }]) {
        const f = facts(o), { shown, folded } = foldFacts("fetch", f);
        assert.deepEqual(names(shown), Object.keys(f)); assert.deepEqual(folded, []);
    }
    assert.deepEqual(foldFacts("fetch", undefined), { shown: [], folded: [] });
});

test("another method is the line's own", () => {
    assert.deepEqual(foldFacts("fetch", facts({ method: "POST" })).shown[0], { label: "POST", value: URL_ });
    assert.equal(row(foldFacts("fetch", facts({ method: "POST" })).shown, "host").value, "example.com");   // the limit was measured beside GET
});

test("any other kind of ask keeps every row", () => {
    for (const kind of ["sh", "put", "server", "page", "navigate", "", "FETCH"]) assert.deepEqual(foldFacts(kind, facts()).folded, [], kind);
});

// --- the host ---

test("the host is folded only behind an address that says it plainly", () => {
    const long = (n) => `https://${"a".repeat(n - "https://.com".length)}.com`;   // an origin of n characters
    for (const u of ["https://example.com/", "http://example.com/a/b", "https://a-b.sub.com/x?y=1#z", "http://127.0.0.1/", `${long(PLAIN_ORIGIN_MAX)}/`, `https://example.com/${"a".repeat(3000)}`]) assert.equal(addressSaysHost(u, new URL(u).hostname), true, u);
    for (const u of [
        "https://user@example.com/", "https://user:pw@example.com/", "https://other.example@example.com/", "https://example.com:8443/",
        "https://example.com./", "https://xn--exmple-cua.com/", "https://sub.xn--p1ai/", "https://exämple.com/", "https://EXAMPLE.com/", "http://[::1]/",
        "https://example.com/@other.example", "https://example.com/%40other", "https://example.com/%2F%2Fother", "https://example.com//other.example/",
        "https://example.com/?u=https://other.example", "https://example.com/?u=https%3A", "https://example.com/\\other", "https://example.com/a b", "https://example.com/\u202Ea",
        `${long(PLAIN_ORIGIN_MAX + 1)}/`,
    ]) assert.equal(addressSaysHost(u, new URL(u).hostname), false, u);
    for (const h of ["other.example", "example.com.", "EXAMPLE.com", "", null, undefined, ["example.com"]]) assert.equal(addressSaysHost("https://example.com/", h), false, String(h));
});

// --- the host, for addresses as they are written ---

/** The card's rows for an address as a call writes it, through the facts the worker builds for it. */
const cardOf = (written) => foldFacts("fetch", fetchFacts(written));
const D = "https://data.example";

test("the host row stays beside an address whose host is not written plainly", () => {
    for (const u of [
        "https://user@data.example/x", "https://user:pass@data.example/x", "https://data.example@other.example/x", "https://data.example:443@other.example/x",
        "https://data.example:8443/x", "http://data.example:443", "http://localhost:3000/x",
        "https://xn--e1afmkfd.xn--p1ai/x", "https://\u0435xample.com/x",
        `${D}./x`, `${D}.`,
        "https://[::1]/x", "https://foo_bar.example/x", `${D}..other.example/x`,
    ]) assert.ok(row(cardOf(u).shown, "host"), u);
});

test("the host row stays beside an address with a mark after its host that a URL parser could take for a host boundary", () => {
    for (const u of [
        ...["%2F", "%2f", "%40", "%5C", "%5c", "%3A", "%3a"].flatMap((m) => [`${D}/a${m}b`, `${D}/?q=${m}`, `${D}/#${m}`]),
        `${D}/a@b`, `${D}//other.example/x`, `${D}/\\@other.example/x`, `${D}\\/other.example/x`, `${D}?q=a@b`, `${D}/#@other.example`, `${D}/?q=https://other.example`,
    ]) assert.ok(row(cardOf(u).shown, "host"), u);
});

test("an address that is not http or does not parse keeps every row", () => {
    for (const url of ["ftp://data.example/x", "file:///etc/passwd", "/x/y", "", "https://other%2fdata.example/x", "https://exa%20mple.example/x"]) assert.deepEqual(foldFacts("fetch", facts({ url })).folded, [], url);
});

test("a host fact that is not the address's own host stays in sight", () => {
    for (const host of [7, null, { h: "data.example" }, "DATA.example", "data.example.", " data.example", "other.example", "data.example:443"]) assert.ok(row(foldFacts("fetch", { ...fetchFacts(`${D}/x`), host }).shown, "host"), JSON.stringify(host));
});

test("a trailing dot on the host folds the effects, which name the address's own host, and keeps the host row", () => {
    const { shown, folded } = cardOf(`${D}./x`);
    assert.equal(row(shown, "host").value, "data.example");
    assert.ok(row(folded, "effects"));
});

test("the host is folded behind an address the card shows in its plain form, however the call wrote it", () => {
    for (const [written, drawn] of [
        [D, `${D}/`], ["http://data.example/a?b=c", "http://data.example/a?b=c"], ["HTTPS://DATA.example/x", `${D}/x`], [`${D}:443/x`, `${D}/x`], ["http://data.example:80/x", "http://data.example/x"],
        [`${D}:/x`, `${D}/x`], ["https://@data.example/x", `${D}/x`], [`${D}/a/./b/../c`, `${D}/a/c`], [`${D}/a\\b`, `${D}/a/b`], [`  ${D}/x  `, `${D}/x`], ["https://da\tta.example/x", `${D}/x`],
        ["https://0x7f.0.0.1/x", "https://127.0.0.1/x"], ["https://2130706433/x", "https://127.0.0.1/x"], ["https://192.168.1.1/x", "https://192.168.1.1/x"],
        [`${D}/a%252fb`, `${D}/a%252fb`], [`${D}/a:b/x`, `${D}/a:b/x`], [`${D}/\u043F`, `${D}/%D0%BF`], ["https://intranet/x", "https://intranet/x"], ["https://localhost/x", "https://localhost/x"],
        [`${D}/${"a".repeat(300)}/x?y=1#z`, `${D}/${"a".repeat(300)}/x?y=1#z`],
    ]) {
        const { shown, folded } = cardOf(written);
        assert.deepEqual(shown, [{ label: "GET", value: drawn }], written);
        assert.ok(row(folded, "host"), written);
    }
});

test("dotted text in the path, the query or the fragment does not keep the host row", () => {
    for (const rest of ["/other.example/login", "/a/b.other.example/c", "/?next=other.example", "/#other.example", "/~other.example/x", "/a.b", "/%2e%2e/other.example"]) assert.ok(row(cardOf(D + rest).folded, "host"), rest);
});

test("a call that uses the sign-in and acts in a tab folds the host of a plain address all the same", () => {
    const { shown, folded } = foldFacts("fetch", fetchFacts(`${D}/x`, { credentials: true, rendered: true, interactive: true }));
    assert.equal(shown.length, 3);
    assert.ok(row(folded, "host"));
});
