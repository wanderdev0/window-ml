// local-address.test.mjs — which URLs name this machine or a local network (src/local-address.ts): the image read's
// refusal and the approval card's line for a fetch of such a URL read the same classifier, and the self-approval
// grant's words name what such a site can reach.
import { test } from "node:test";
import assert from "node:assert";
import { readFileSync, mkdtempSync, writeFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";

const { isBlockedFetchTarget, localHostOf, addressValue, SPECIAL_BLOCKS, EMBEDS_V4 } = await import("../src/local-address.ts");
const { boundaryPoints, referenceLocal, referenceBlocks, registryRows, urlOf, tlds, specialUseNames, EXTRA_BLOCKS, EMBEDDING } = await import("./fixtures/iana-blocks.mjs");

// --- the classifier, over every address class ---

/** Each URL, the host the card names (null: public, no line). Enumerated by class, each class at its edges. */
const TABLE = [
    // loopback
    ["http://127.0.0.1/", "127.0.0.1"],
    ["http://127.255.255.254:8080/x", "127.255.255.254:8080"],
    ["http://[::1]/", "[::1]"],
    ["http://localhost/", "localhost"],
    ["http://localhost:3000/api", "localhost:3000"],
    ["http://localhost./", "localhost."],
    ["http://app.localhost/", "app.localhost"],
    // 10/8
    ["http://10.0.0.1/", "10.0.0.1"],
    ["http://10.255.255.255/", "10.255.255.255"],
    // 172.16/12 at both ends, and the public addresses just outside it
    ["http://172.16.0.1/", "172.16.0.1"],
    ["http://172.31.255.255/", "172.31.255.255"],
    ["http://172.15.255.255/", null],
    ["http://172.32.0.1/", null],
    // 192.168/16
    ["http://192.168.1.1/", "192.168.1.1"],
    // link-local, the cloud metadata address
    ["http://169.254.169.254/latest/meta-data/", "169.254.169.254"],
    // CGNAT, a tailnet
    ["http://100.64.0.1/", "100.64.0.1"],
    ["http://100.127.255.255/", "100.127.255.255"],
    ["http://100.63.255.255/", null],
    // IPv6 unique-local and link-local
    ["http://[fc00::1]/", "[fc00::1]"],
    ["http://[fd12:3456::1]/", "[fd12:3456::1]"],
    ["http://[fe80::1]/", "[fe80::1]"],
    // the unspecified address
    ["http://0.0.0.0/", "0.0.0.0"],
    ["http://[::]/", "[::]"],
    // loopback spelled as a number, as the URL parser reads it
    ["http://2130706433/", "127.0.0.1"],
    ["http://0x7f000001/", "127.0.0.1"],
    ["http://0177.0.0.1/", "127.0.0.1"],
    // IPv4-mapped IPv6
    ["http://[::ffff:127.0.0.1]/", "[::ffff:7f00:1]"],
    ["http://[::ffff:192.168.0.1]/", "[::ffff:c0a8:1]"],
    // names that resolve only locally
    ["http://printer/", "printer"],
    ["http://nas.local/", "nas.local"],
    ["http://db.internal/", "db.internal"],
    ["http://router.lan/", "router.lan"],
    ["http://hub.home.arpa/", "hub.home.arpa"],
    // userinfo: the host is what follows the @, and the mirror is public
    ["http://example.com@127.0.0.1/", "127.0.0.1"],
    ["http://127.0.0.1@example.com/", null],
    // https takes the same rule
    ["https://192.168.0.10:8443/", "192.168.0.10:8443"],
    // public
    ["https://example.com/", null],
    ["http://8.8.8.8/", null],
    ["http://[2606:4700::1111]/", null],
    ["https://localhost.example.com/", null],
];

test("localHostOf names the host of every non-public address class, and nothing for a public one", () => {
    for (const [url, host] of TABLE) assert.equal(localHostOf(url), host, url);
});

test("isBlockedFetchTarget agrees with localHostOf on every http(s) URL in the table", () => {
    for (const [url, host] of TABLE) assert.equal(isBlockedFetchTarget(url), host !== null, url);
});

test("a URL that is not http(s), or does not parse, gets no line, and the image read still refuses it", () => {
    for (const url of ["file:///etc/passwd", "ftp://127.0.0.1/", "ftp://example.com/", "ws://example.com/", "not a url", ""]) {
        assert.equal(localHostOf(url), null, url);
        assert.equal(isBlockedFetchTarget(url), true, url);
    }
});

// --- the address table against IANA's special-purpose registries (tests/fixtures/iana/, 2026-12-05) ---

test("both sides of every registry block's boundary answer as the registry's Globally Reachable column says", () => {
    // The classifier is piecewise constant on addresses, so its answer can change only at a block's edge: each block's
    // first and last address and the ones just outside them, for every registry row (N/A and blank too), multicast,
    // fec0::/10 and the three embedding blocks.
    const points = boundaryPoints();
    assert.ok(points.length > 150, `setup: ${points.length} points`);
    const wrong = points.filter((p) => isBlockedFetchTarget(urlOf(p)) !== referenceLocal(p.v, p.bits)).map((p) => p.address);
    assert.deepEqual(wrong, []);
});

test("the table lists exactly the registry's decided blocks and the extras, and embeds exactly the three", () => {
    // A block in the registry the table leaves out, or one the table adds, shows here even where its boundary points
    // happen to agree. The three embedding blocks answer for the IPv4 address inside, so they are not in the table.
    const ref = referenceBlocks().filter((b) => !EMBEDDING.includes(b.cidr)).map((b) => `${b.cidr} ${b.local}`);
    assert.deepEqual(SPECIAL_BLOCKS.map(([c, l]) => `${c} ${l}`).sort(), ref.sort());
    assert.deepEqual([...EMBEDS_V4].sort(), [...EMBEDDING].sort());
    assert.deepEqual(EXTRA_BLOCKS.map(([c]) => c), ["224.0.0.0/4", "ff00::/8", "fec0::/10", "2002::/16"]);
});

test("the registries do not list multicast or fec0::/10, and mark 6to4 N/A, which is why they are added", () => {
    const decided = registryRows().filter((r) => r.reachable === "True" || r.reachable === "False").map((r) => r.cidr);
    for (const [c] of EXTRA_BLOCKS) assert.ok(!decided.includes(c), `${c} is decided in the registry now: drop it from the extras`);
    assert.deepEqual(registryRows().filter((r) => r.cidr === "2002::/16").map((r) => r.reachable), ["N/A"]);
});

test("a block the registry marks N/A or leaves blank takes the answer of the block around it: Teredo local; 6to4 is an extra", () => {
    const undecided = registryRows().filter((r) => r.reachable !== "True" && r.reachable !== "False").map((r) => `${r.cidr} ${r.reachable || "blank"}`);
    assert.deepEqual(undecided, ["192.88.99.0/24 blank", "2001::/32 N/A", "2001:10::/28 blank", "2002::/16 N/A"]);
    assert.equal(localHostOf("http://192.88.99.1/"), null, "6to4 relay anycast, deprecated: no block around it");
    assert.equal(localHostOf("http://[2001::1]/"), "[2001::1]", "Teredo: inside 2001::/23");
    assert.equal(localHostOf("http://[2001:10::1]/"), "[2001:10::1]", "ORCHID, deprecated: inside 2001::/23");
    assert.equal(localHostOf("http://[2002:c0a8:101::1]/"), "[2002:c0a8:101::1]", "6to4: added as local");
    assert.equal(localHostOf("http://[2002:808:808::1]/"), "[2002:808:808::1]", "6to4 wrapping a public IPv4: local, by the block");
});

test("the longest block decides whatever order the table is in: a copy with the table reversed answers the same", async () => {
    // A classifier that let the first or the last holding block decide would pass on one order of the table and fail on
    // the other; the boundary rows see only the order the source has.
    const src = readFileSync(path.resolve(import.meta.dirname, "../src/local-address.ts"), "utf8");
    const m = src.match(/(export const SPECIAL_BLOCKS[^=]*= )(\[[\s\S]*?\n\]);/);
    assert.ok(m && !/^import /m.test(src), "setup: the table is one literal and the module imports nothing");
    const rows = JSON.parse(m[2].replace(/,\s*\]$/, "]"));
    assert.deepEqual(rows, SPECIAL_BLOCKS.map((r) => [...r]), "setup: the literal parsed is the exported table");
    const dir = mkdtempSync(path.join(os.tmpdir(), "local-address-reversed-"));
    try {
        const copy = path.join(dir, "local-address-reversed.ts");
        writeFileSync(copy, src.replace(m[0], `${m[1]}${JSON.stringify(rows.reverse())};`));
        const reversed = await import(copy);
        assert.deepEqual(reversed.SPECIAL_BLOCKS.map((r) => r[0]), SPECIAL_BLOCKS.map((r) => r[0]).reverse());
        const differ = boundaryPoints().filter((p) => reversed.isBlockedFetchTarget(urlOf(p)) !== isBlockedFetchTarget(urlOf(p))).map((p) => p.address);
        assert.deepEqual(differ, []);
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }
});

test("addressValue reads a dotted quad or a canonical IPv6 address, and nothing malformed", () => {
    assert.deepEqual(addressValue("127.0.0.1"), { v: 0x7f000001n, bits: 32 });
    for (const a of ["256.0.0.1", "1:2:3:4:5:6:7::8:9", "1:2:3", "12345::1", "::g"]) assert.equal(addressValue(a), null, a);
});

// --- what the classifier is handed: spellings of one address ---

test("each spelling is judged as the URL parser hands it over", () => {
    // [URL as written, what URL.hostname hands the classifier, the card's host or null].
    const rows = [
        ["http://2130706433/", "127.0.0.1", "127.0.0.1"],
        ["http://0x7f.1/", "127.0.0.1", "127.0.0.1"],
        ["http://017700000001/", "127.0.0.1", "127.0.0.1"],
        ["http://[::ffff:127.0.0.1]/", "[::ffff:7f00:1]", "[::ffff:7f00:1]"],
        ["http://[::ffff:8.8.8.8]/", "[::ffff:808:808]", null],
        ["http://[::127.0.0.1]/", "[::7f00:1]", "[::7f00:1]"],
        ["http://[::2]/", "[::2]", "[::2]"],
        ["http://[64:ff9b::127.0.0.1]/", "[64:ff9b::7f00:1]", "[64:ff9b::7f00:1]"],
        ["http://[64:ff9b::1]/", "[64:ff9b::1]", "[64:ff9b::1]"],
        ["http://[64:ff9b::8.8.8.8]/", "[64:ff9b::808:808]", null],
        ["http://[2002:7f00:1::]/", "[2002:7f00:1::]", "[2002:7f00:1::]"],
        ["http://[2001:0:4136:e378:8000:63bf:3fff:fdd2]/", "[2001:0:4136:e378:8000:63bf:3fff:fdd2]", "[2001:0:4136:e378:8000:63bf:3fff:fdd2]"],
    ];
    for (const [url, handed, host] of rows) {
        assert.equal(new URL(url).hostname, handed, `${url} is handed over as ${handed}`);
        assert.equal(localHostOf(url), host, url);
    }
});

test("a public name that resolves to a private address is judged by its name: public (a stated limit)", () => {
    // A worker cannot resolve DNS (local-address.ts, isBlockedFetchTarget).
    for (const url of ["http://127.0.0.1.nip.io/", "http://10.0.0.1.sslip.io/"]) assert.equal(localHostOf(url), null, url);
});

// --- names: a suffix on a label boundary, every TLD, every special-use name ---

test("a local suffix counts only on a label boundary; the bare suffix as the whole name stays local", () => {
    for (const [url, host] of [
        ["http://example.milan/", null], ["http://example.xlocal/", null], ["http://a.notinternal/", null], ["http://a.myhome.arpa/", null],
        ["http://example.lan/", "example.lan"], ["http://lan/", "lan"], ["http://local/", "local"], ["http://home.arpa/", "home.arpa"],
    ]) assert.equal(localHostOf(url), host, url);
});

test("no name under a delegated TLD reads as local (IANA's TLD list, 2026-12-05)", () => {
    const list = tlds();
    assert.ok(list.length > 1000, `setup: ${list.length} TLDs`);
    assert.deepEqual(list.filter((t) => localHostOf(`http://a.${t}/`) !== null), []);
});

test("each IANA special-use name reads as it did before this table: x.local, x.localhost and x.home.arpa local, the rest public", () => {
    const names = specialUseNames();
    assert.ok(names.includes("local") && names.includes("home.arpa"), "setup: the registry read");
    const local = ["home.arpa", "local", "localhost"];
    for (const n of names) assert.equal(localHostOf(`http://x.${n}/`) !== null, local.includes(n), n);
    // `.lan`, `.home` and `.corp` are not IANA's: `.lan` is our own list's, the other two are not on it.
    assert.equal(localHostOf("http://x.lan/"), "x.lan");
    assert.equal(localHostOf("http://x.home/"), null);
    assert.equal(localHostOf("http://x.corp/"), null);
});

// --- the self-approval grant's words ---

test("every copy of the self-approval words names the person's machine and local network", () => {
    const copies = [
        ["src/self-approval-words.tsx", "fetch pages using your logins, and reach addresses on your machine and local network, without asking you each time"],
        ["src/sidebar/settings/settings.tsx", "fetch pages with your logins, and reach addresses on your machine and local network, without asking you each time"],
    ];
    for (const [file, words] of copies) {
        const text = readFileSync(new URL(`../${file}`, import.meta.url), "utf8").replace(/<\/?strong>/g, "");
        assert.ok(text.includes(words), `${file} carries the words`);
        assert.ok(!/and fetch pages (using|with) your logins, without/.test(text), `${file} has no copy of the old words`);
    }
    for (const file of ["src/popup/waiting.tsx", "src/sidebar/settings/requests-section.tsx"]) assert.ok(readFileSync(new URL(`../${file}`, import.meta.url), "utf8").includes("<SelfApprovalWhat />"), `${file} draws the shared words`);
});
