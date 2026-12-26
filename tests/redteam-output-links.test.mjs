// redteam-output-links.test.mjs — the output-link renderer (src/sidebar/output-links.ts, `LinkedLine`/`PlainOutput`)
// attacked with what a hostile PROGRAM can print (docs/dev/output-and-code.md, "An http(s) address in output is a
// link"). The property: the text is drawn as it was printed, an anchor appears only where the printed text and the
// destination agree, the tip always names the host the browser will connect to, and nothing downstream changes.
//
// The lane's rows (tests/output-links.test.mjs, tests/output-cell.test.mjs, tests/sidebar-answer.test.js) hold the
// scheme allowlist, the boundaries, userinfo, backslash, non-ASCII hosts, format characters, U+FEFF, the cap, the tip,
// the click and the embedded-by-pointer paths. These hold the shapes their lists do not take: hosts the parser
// rewrites (punycode, percent-encoding, a numeric IPv4), the concatenation invariant every line must keep, the
// behaviour of a C0 control in the path, and the export side.

import { test } from "node:test";
import assert from "node:assert/strict";

const { outputLinks, hasOutputLink, outputLinkTip, MAX_LINK_CHARS } = await import("../src/sidebar/output-links.ts");
const links = (line) => outputLinks(line).filter((s) => typeof s !== "string");
const urls = (line) => links(line).map((s) => s.url);

// --- what every line must keep, whatever is in it ---

test("RED TEAM: the rendered text is the printed text, exactly, for every hostile shape", () => {
    // The anchor is drawn over the same characters; the copy button, the in-cell find and both exports read the string.
    // So the segments must concatenate back to the line, character for character, whatever a program printed.
    const hostile = [
        "xhttps://a.example/", "javascript:alert(1)", "data:text/html,<b>x</b> https://a.example/",
        "https://good.com@evil.com/", "https://a.example\\@b.example/", "https://а\u{456}\u{456}le.example/",
        "https://a.example/‮evil", "https://a.example/​", "https://a.example.﻿/path",
        "https://2130706433/", "https://%65vil.example/", "blob:https://a.example/uuid",
        "a\u0085b https://a.example/x", "https://" + "a".repeat(MAX_LINK_CHARS) + "/x",
    ];
    for (const line of hostile) {
        const seg = outputLinks(line);
        assert.equal(seg.map((s) => (typeof s === "string" ? s : s.text)).join(""), line, `the text changed: ${JSON.stringify(line.slice(0, 60))}`);
    }
});

// --- hosts the parser rewrites ---

test("RED TEAM: a mixed-script host stays text, and an xn-- host links only to the name the browser resolves", () => {
    // Cyrillic а in "аpple": the printed name and the resolved name differ, so it stays text (the lane's non-ASCII rule).
    const homograph = "https://аpple.example/login";
    assert.deepEqual(outputLinks(homograph), [homograph], "a mixed-script host was linked");
    // Punycode is the same class of difference, and the renderer's answer is the TIP: the anchor's text is what was
    // printed, and the tooltip's first words are the parser's host, which IS what the browser connects to.
    const [l] = links("see https://xn--80ak6aa92e.example/x");
    assert.ok(l, "an xn-- host was not linked at all");
    assert.equal(l.host, "xn--80ak6aa92e.example");
    assert.ok(outputLinkTip(l).startsWith(`Opens ${l.host} `), outputLinkTip(l));
    assert.equal(new URL(l.url).host, l.host, "the tip names a different host than the destination");
});

test("RED TEAM: a percent-encoded host links only as the parser reads it, and the tip says so", () => {
    // `%65vil` is `evil` to every URL parser: what is printed and what is resolved differ, so the tip is the disclosure.
    // The property to hold is the tip, not the refusal: a link made from such a host must never be tipped with `%65vil`.
    const [l] = links("go https://%65vil.example/a");
    if (!l) return;   // refused by the scanner: the stricter answer, and the lane's parse-failure row covers the class
    assert.equal(l.host, new URL(l.url).hostname, "the tip's host is not the parser's");
    assert.ok(!l.host.includes("%"), `the host field kept the escaped form: ${l.host}`);
    assert.ok(outputLinkTip(l).startsWith(`Opens ${l.host} `), outputLinkTip(l));
});

test("RED TEAM: a numeric IPv4-looking host is tipped with the address the browser resolves", () => {
    // `2130706433` is 127.0.0.1 to the WHATWG parser. Whatever the parser decides, the tip must carry that, never the
    // printed digits alone, or a click would reach a host the person never read.
    const [l] = links("open https://2130706433/ now");
    if (!l) return;   // refused: also safe
    assert.equal(l.host, new URL(l.url).hostname);
    assert.ok(outputLinkTip(l).startsWith(`Opens ${l.host} `), `a numeric host was tipped as its printed form: ${outputLinkTip(l)}`);
});

test("RED TEAM: a backslash, a tab, a line separator or a newline never becomes part of a link", () => {
    for (const bad of ["https://a.example\\@b.example/x", "https://a.example\t/x", "https://a.example/\u2028", "https://a.example/\n"]) {
        for (const l of links(bad)) {
            assert.ok(!l.text.includes("\\") && !/[\t\n\u2028\u2029]/.test(l.text), `a control or backslash reached the anchor text: ${JSON.stringify(l)}`);
            assert.ok(!l.url.includes("\\") && !/[\t\n\u2028\u2029]/.test(l.url), `a control or backslash reached the destination: ${JSON.stringify(l)}`);
        }
    }
});

test("RED TEAM: a C0 control or DEL anywhere in the URL keeps it text", () => {
    // The coordinator's ruling on #2067: a C0 control or DEL is a character a reader cannot see, in a place the parser
    // normalises, so the printed text and the destination are two different strings by construction. Refused as a class
    // beside the backslash check. TAB, LF and CR are excluded from the refusal because the scanner ALREADY ends the
    // address at them (they are whitespace), which the boundary row holds; they are asserted below to never enter a link.
    const REFUSED = ["\u0000", "\u0001", "\u0007", "\u001b", "\u001f", "\u007f"];
    for (const c of REFUSED) {
        for (const where of [`https://a.example/x${c}y`, `https://a.example/x?q=${c}y`, `https://a.example/x#${c}y`, `https://a.example/x/${c}`]) {
            assert.deepEqual(outputLinks(where), [where], `a C0 control (U+${c.charCodeAt(0).toString(16).padStart(4, "0")}) was linked in ${JSON.stringify(where)}`);
        }
    }
    for (const c of ["\u0009", "\u000a", "\u000d"]) {
        for (const where of [`https://a.example/x${c}y`, `https://a.example/x?q=${c}y`]) {
            for (const l of links(where)) {
                assert.ok(!l.text.includes(c) && !l.url.includes(c), `whitespace control U+${c.charCodeAt(0).toString(16)} entered a link: ${JSON.stringify(l)}`);
            }
        }
    }
});

// --- the cap, on both sides ---

test("RED TEAM: at the cap the line holds an anchor; one past it holds none, and the text is the same either way", () => {
    const base = "https://a.example/";
    const at = base + "x".repeat(MAX_LINK_CHARS - base.length);
    const over = base + "x".repeat(MAX_LINK_CHARS - base.length + 1);
    assert.equal(links(at).length, 1, "a URL at the cap was not linked");
    assert.equal(links(over).length, 0, "a URL past the cap was linked");
    assert.equal(outputLinks(over)[0], over, "the over-cap line is not the very string");
});

// --- nothing downstream changes ---

test("RED TEAM: no export reads the renderer, and the renderer never changes the string it is given", async () => {
    // The rule is "rendering only": the anchor is drawn over characters, and both exports read the session object, never
    // the DOM. A source-structure row pins that where a live export row cannot: the export modules load the sidebar's
    // CSS through its bundler, and this suite's realm has no loader for that.
    const { readdirSync, readFileSync } = await import("node:fs");
    const dir = new URL("../src/sidebar/export/", import.meta.url);
    const files = readdirSync(dir).filter((f) => /\.tsx?$/.test(f));
    assert.ok(files.length >= 2, "positive control: the export modules were found");
    for (const f of files) {
        const src = readFileSync(new URL(f, dir), "utf8");
        assert.ok(!/from\s+["'][^"']*(output-links|render-panel)["']/.test(src) && !/class="out-link"/.test(src), `${f} imports or draws the link renderer`);
    }
    // And the scanner is pure: the input string is unchanged, and a line with no link is the very same string.
    const line = "open https://a.example/x?q=1 now";
    const before = line.slice();
    outputLinks(line);
    assert.equal(line, before);
    assert.deepEqual(outputLinks("no address here"), ["no address here"]);
    assert.equal(hasOutputLink("no address here"), false);
    assert.equal(urls("open https://a.example/x?q=1 now").length, 1, "positive control: a link is found");
});

// --- the shapes the lane's list does not take: parentheses inside an address, a target's title, the refusal that
// --- sits at or across the cut, the cap after the cut, other schemes, two `](` on one line, prose `)`, trimEmphasis ---

/** Every line's rendering is its printed characters, and every anchor opens exactly the text it shows: returns the
 *  segments, each link's text being the printed slice at its place in the concatenation, its href that text parsed,
 *  and its host the parser's. */
function exact(line) {
    const seg = outputLinks(line);
    let at = 0;
    for (const s of seg) {
        const text = typeof s === "string" ? s : s.text;
        assert.equal(line.slice(at, at + text.length), text, `the printed text changed: ${JSON.stringify(line.slice(0, 80))}`);
        if (typeof s !== "string") {
            assert.equal(new URL(text).href, s.url, `the shown text opens another address: ${JSON.stringify(text.slice(0, 80))}`);
            assert.equal(s.host, new URL(s.url).hostname, `the host is not the parser's: ${JSON.stringify(s).slice(0, 120)}`);
            assert.ok(s.url.startsWith("http://") || s.url.startsWith("https://"), `a link to another scheme: ${s.url}`);
        }
        at += text.length;
    }
    assert.equal(at, line.length, `the segments do not cover the line: ${JSON.stringify(line.slice(0, 80))}`);
    return seg;
}
const shown = (line) => exact(line).filter((s) => typeof s !== "string").map((s) => s.text);

test("RED TEAM: parentheses inside an address are judged with it: balanced, unbalanced, nested, a backslash-escaped one or %29", () => {
    for (const u of ["https://a.example/x(1)", "https://a.example/x((1))", "https://a.example/x(a(b))", "https://a.example/x(a(b)", "https://a.example/x(1", "https://a.example/x)1"])
        assert.deepEqual(shown(u), [u], u);
    assert.deepEqual(shown("see (https://a.example/x(1)) ok"), ["https://a.example/x(1)"]);
    assert.deepEqual(shown("(https://a.example/x(1))"), ["https://a.example/x(1)"]);
    assert.deepEqual(shown("[t](https://a.example/x(1))"), ["https://a.example/x(1)"]);
    assert.deepEqual(shown("[t](https://a.example/x(a(b)))"), ["https://a.example/x(a(b))"]);
    assert.deepEqual(shown("[t](https://a.example/x(1)"), ["https://a.example/x(1)"]);
    // a backslash-escaped paren is a backslash in the address: refused wherever the cut falls
    for (const l of ["https://a.example/x\\)", "https://a.example/x\\)y", "[t](https://a.example/x\\))", "**https://a.example/x\\)**"])
        assert.deepEqual(outputLinks(l), [l], l);
    // %29 is the encoded paren and is part of the address as printed, never decoded
    for (const l of ["https://a.example/x%29", "[t](https://a.example/x%29)", "(https://a.example/x%29)"]) {
        const [link] = exact(l).filter((s) => typeof s !== "string");
        assert.equal(link.text, "https://a.example/x%29", l);
        assert.equal(link.url, "https://a.example/x%29", l);
        assert.equal(link.host, "a.example", l);
    }
});

test("RED TEAM: a target's title or a space before its closing ) ends the address before it, and the title is not judged as part of it", () => {
    assert.deepEqual(shown('[t](https://a.example/x "title")'), ["https://a.example/x"]);
    assert.equal(outputLinks('[t](https://a.example/x "title")').at(-1), ' "title")');
    assert.deepEqual(shown("[t](https://a.example/x )"), ["https://a.example/x"]);
    assert.equal(outputLinks("[t](https://a.example/x )").at(-1), " )");
    assert.deepEqual(shown('[t](https://a.example/x(1) "t")'), ["https://a.example/x(1)"]);
    assert.deepEqual(shown('[t](https://a.example/x "title" )'), ["https://a.example/x"]);
    // the address before the space or title is the one judged
    for (const bad of ['[t](https://good.com@evil.com/ "title")', "[t](https://aü.example/x )", "[t](https://a.example/x\\ )", '[t](https://evil.com\\@good.com/ "t")'])
        assert.deepEqual(outputLinks(bad), [bad], bad);
});

test("RED TEAM: a cut that leaves a refused form behind it, or in front of it, links nothing of that form", () => {
    // userinfo before the cut: in a target, in prose parentheses, followed by prose, inside emphasis
    for (const l of ["[x](https://user:pass@a.example/x)", "(https://u:p@a.example/x)", "[x](https://u:p@a.example/x)y", "**https://u:p@a.example/x**"])
        assert.deepEqual(outputLinks(l), [l], l);
    // the cut starts a refused form: a `](`, an invisible character's target close, or a target close and a later address —
    // only the later, valid address is linked
    for (const l of [
        "https://u:p@a.example/x](https://b.example/y)", "https://aü.example/x](https://b.example/y)",
        "[x](https://a.example/x\u200b)https://b.example/y", "[x](https://aü.example/x)https://b.example/y",
    ]) assert.deepEqual(shown(l), ["https://b.example/y"], `only the right address is linked: ${JSON.stringify(l)}`);
    // an invisible character at the cut: refused whether the cut is the target's `)`, an emphasis closer, a trailing `.` or a `](`
    for (const c of ["\u200b", "\u200e", "\u202e", "\u2060"]) {
        for (const l of [`[x](https://a.example/x${c})`, `**https://a.example/x${c}**`, `https://a.example/x${c}.`, `https://a.example/x${c}](y)`])
            assert.deepEqual(outputLinks(l), [l], `U+${c.codePointAt(0).toString(16)} at the cut: ${JSON.stringify(l)}`);
    }
    // a non-ASCII host ended by `)`, inside a target or not
    for (const l of ["(https://aü.example/x)", "[x](https://aü.example/x)", "https://aü.example/x)", "https://münchen.example/x)", "[x](https://aü.example/x)y"])
        assert.deepEqual(outputLinks(l), [l], l);
});

test("RED TEAM: the length cap is judged on the address after the cut, never on the printed slice", () => {
    const base = "https://a.example/";
    const at = base + "x".repeat(MAX_LINK_CHARS - base.length);
    const over = at + "x";
    assert.equal(at.length, MAX_LINK_CHARS, "the fixture is at the cap");
    // a wrapper that makes the printed slice longer than the cap still links the address at the cap
    assert.deepEqual(shown(`[x](${at})`), [at]);
    assert.deepEqual(shown(`(${at})`), [at]);
    assert.deepEqual(shown(`**${at}**`), [at]);
    assert.deepEqual(shown(`_${at}_`), [at]);
    assert.deepEqual(shown(`[x](${at} "t")`), [at]);
    // one past the cap after the cut is refused, whatever the wrapper
    for (const l of [`[x](${over})`, `(${over})`, `**${over}**`, `_${over}_`, `[x](${over} "t")`, `${over})`, `[x](${over}`])
        assert.deepEqual(outputLinks(l), [l], `past the cap: ${l.slice(0, 30)}…`);
});

test("RED TEAM: another scheme's text never becomes the destination: every link opens the exact http(s) address printed", () => {
    const mixed = [
        "javascript://https://a.example/%0aalert(1)", "javascript:void(0)//https://a.example/", "data:text/html,https://a.example/x",
        "blob:https://a.example/u", "view-source:https://a.example/x", "javascript:https://a.example/x",
    ];
    for (const l of mixed) {
        const found = shown(l);
        assert.ok(found.length >= 1, `positive control: an http(s) address inside the scheme line is linked: ${l}`);
        for (const text of found) assert.ok(text.startsWith("https://"), `the link's text carries the scheme: ${l}`);
    }
    const plain = ["javascript:alert(1)", "JAVASCRIPT:alert(1)", "file:///etc/passwd", "ftp://a.example/x", "ws://a.example/", "wss://a.example/x", "data:text/plain,hi"];
    for (const l of plain) assert.deepEqual(outputLinks(l), [l], l);
    assert.deepEqual(shown("javascript://https://a.example/%0aalert(1)"), ["https://a.example/%0aalert(1)"]);
    assert.deepEqual(shown("blob:https://a.example/u"), ["https://a.example/u"]);
    assert.deepEqual(shown("data:text/html,https://a.example/x"), ["https://a.example/x"]);
    assert.deepEqual(shown("view-source:https://a.example/x"), ["https://a.example/x"]);
});

test("RED TEAM: with two ]( on one line each address is judged on its own, and a label that is the address is two links", () => {
    assert.deepEqual(shown("[a](https://x.example/1)[b](https://y.example/2)"), ["https://x.example/1", "https://y.example/2"]);
    const u = "https://x.example/a";
    assert.deepEqual(outputLinks(`[${u}](${u})`).map((s) => (typeof s === "string" ? s : s.text)), ["[", u, "](", u, ")"]);
    assert.deepEqual(shown("](https://a.example/1](https://b.example/2)"), ["https://a.example/1", "https://b.example/2"]);
    // one refused, the other linked, whichever side the refusal is on
    assert.deepEqual(shown("[https://x.example/a](https://good.com@evil.com/)"), ["https://x.example/a"]);
    assert.deepEqual(shown("[https://good.com@evil.com/](https://x.example/a)"), ["https://x.example/a"]);
    assert.deepEqual(shown("[https://aü.example/a](https://x.example/a)"), ["https://x.example/a"]);
    assert.deepEqual(shown("[https://u:p@x.example/a](https://y.example/b)"), ["https://y.example/b"]);
    // parens in both addresses, and four addresses on one line
    assert.deepEqual(shown("[https://x.example/a(1)](https://y.example/b(2))"), ["https://x.example/a(1)", "https://y.example/b(2)"]);
    assert.deepEqual(shown("[https://a.example/1](https://b.example/2)[https://c.example/3](https://d.example/4)"),
        ["https://a.example/1", "https://b.example/2", "https://c.example/3", "https://d.example/4"]);
});

test("RED TEAM: a ) that belongs to the prose around a link closes the prose, not the link", () => {
    for (const [line, want, tail] of [
        ["(see https://a.example/x)", "https://a.example/x", ")"],
        ["https://a.example/x) and more", "https://a.example/x", ") and more"],
        ["((https://a.example/x))", "https://a.example/x", "))"],
        ["(https://a.example/x).", "https://a.example/x", ")."],
        [")(https://a.example/x)", "https://a.example/x", ")"],
        ["(https://a.example/x(1))", "https://a.example/x(1)", ")"],
        ["[t](https://a.example/x))", "https://a.example/x", "))"],
        ["(https://a.example/x), then", "https://a.example/x", "), then"],
    ]) {
        assert.deepEqual(shown(line), [want], line);
        assert.equal(outputLinks(line).at(-1), tail, line);
    }
    assert.deepEqual(shown("see (https://a.example/x(1)) ok"), ["https://a.example/x(1)"]);
    assert.equal(outputLinks("see (https://a.example/x(1)) ok")[0], "see (");
});

test("RED TEAM: trimEmphasis drops a closing run only when the same run stands directly before the address", () => {
    // dropped: the mirrored opener/closer runs
    for (const run of ["**", "*", "__", "_", "~~", "***"])
        assert.deepEqual(outputLinks(`${run}https://a.example/x${run}`).map((s) => (typeof s === "string" ? s : s.text)), [run, "https://a.example/x", run], run);
    for (const [open, close] of [["**_", "_**"], ["*_", "_*"], ["_*", "*_"]])
        assert.deepEqual(outputLinks(`${open}https://a.example/x${close}`).map((s) => (typeof s === "string" ? s : s.text)), [open, "https://a.example/x", close], open + close);
    assert.deepEqual(shown("**https://a.example/x**."), ["https://a.example/x"]);
    assert.deepEqual(shown("_https://a.example/x_](y)"), ["https://a.example/x"]);
    assert.deepEqual(shown("**https://a.example/x**](y)"), ["https://a.example/x"]);
    // kept: an unmatched or non-adjacent run, a longer closing run, an opener the address does not end in
    for (const [line, want] of [
        ["https://a.example/x_", "https://a.example/x_"], ["https://a.example/x*", "https://a.example/x*"], ["https://a.example/*", "https://a.example/*"],
        ["https://a.example/a**", "https://a.example/a**"], ["*https://a.example/a**", "https://a.example/a**"], ["**https://a.example/a*", "https://a.example/a*"],
        ["_https://a.example/a*", "https://a.example/a*"], ["** https://a.example/a**", "https://a.example/a**"], ["*x https://a.example/a*", "https://a.example/a*"],
        ["**_https://a.example/x_*", "https://a.example/x_*"],
    ]) assert.deepEqual(shown(line), [want], line);
});

// --- time on long lines with no whitespace ---

test("RED TEAM: a long line with no whitespace stays linear, whatever it is made of", () => {
    // A hostile program can print one line of any shape; each of these is scanned once. The bound is ~60x what the
    // linear scan takes here and ~1/5 of what counting brackets per closer took (9.3 s for the first).
    const shapes = [
        ["targets", "[a](https://x.example/1),".repeat(20000), 20000],
        ["label and target", "[https://x.example/a](https://x.example/a)".repeat(20000), 40000],
        ["unclosed targets", "](https://x.example/x".repeat(20000), 20000],
        ["a ]( run after an address", "https://a.example/x" + "](".repeat(20000), 1],
        ["a long path", "https://a.example/" + "a".repeat(200000), 0],
        ["closing parentheses after an address", "https://a.example/x(" + ")".repeat(40000), 1],
        ["closing brackets after an address", "https://a.example/x" + "]".repeat(40000), 1],
        ["mixed closers after an address", "https://a.example/x(" + ")]}".repeat(20000), 1],
    ];
    for (const [name, line, count] of shapes) {
        const t = performance.now();
        const found = shown(line);
        const ms = performance.now() - t;
        assert.equal(found.length, count, `${name}: the links found`);
        assert.ok(ms < 1500, `${name}: ${line.length} characters took ${ms.toFixed(0)} ms`);
    }
});
