// redteam-sidebar-server-tools.test.js — a hostile server's bundle names, ids, function names, descriptions and error
// text carry bidi, invisible, control and tag characters; Settings' server-tool rows and error line must draw each
// visibly in its own element, cannot forge markers, and keep the stored identity exact.
const { test, after } = require("node:test");
const assert = require("node:assert");
const { closeSidebarWorlds, loadSidebarWorld } = require("./helpers");
const { openSettings } = require("./sidebar-helpers");

after(closeSidebarWorlds);

const markOf = (cp) => `⟨U+${cp.toString(16).toUpperCase().padStart(4, "0")}⟩`;
const chars = (list) => list.map((cp) => ({ ch: String.fromCodePoint(cp), mark: markOf(cp) }));
const BIDI = chars([0x2066, 0x2067, 0x2068, 0x2069, 0x202a, 0x202b, 0x202c, 0x202d, 0x202e]);
const INVISIBLE = chars([0x061c, 0x200e, 0x200f, 0x200b, 0x200c, 0x200d, 0x2060, 0xfeff, 0x00ad, 0x3164, 0x034f, 0xfe0f, 0xe0041]);
const CONTROLS = chars([0x0007, 0x000b, 0x001b, 0x007f, 0x0085, 0x2028, 0x2029]);
const seqOf = (prefix, list) => `${prefix}${list.map((c) => c.ch).join("|")}end`;

async function curating(words) {
    const fn = { name: words("fn"), description: words("desc"), parameters: { type: "object", properties: {} } };
    const bundles = [
        { id: words("first"), name: words("bundle"), description: "d", kind: "local", functions: [fn] },
        { id: words("noname"), description: "d", kind: "local", functions: [{ ...fn, name: "g" }] },
    ];
    const w = await loadSidebarWorld({ serverTools: bundles });
    await openSettings(w, "Advanced");
    [...w.shadow.querySelectorAll(".disc-head")].find((b) => /server tools/i.test(b.textContent)).click();
    await w.flush();
    const [first, second] = w.shadow.querySelectorAll(".srv-bundle");
    return { w, bundles, first, second,
        bundle: first.querySelector(".srv-bundle-name"),
        noname: second.querySelector(".srv-bundle-name"),
        fn: first.querySelector(".srv-fn code"),
        desc: first.querySelector(".srv-fn .hint"),
    };
}

function checks(el, label, list) {
    assert.ok(el, `${label}: drawn`);
    const text = el.textContent;
    for (const c of list) {
        assert.ok(!text.includes(c.ch), `${label}: U+${c.ch.codePointAt(0).toString(16)} is not raw: ${JSON.stringify(text.slice(0, 300))}`);
        const marks = [...el.querySelectorAll(".ctl-mark")].map((m) => m.textContent);
        assert.ok(marks.includes(c.mark), `${label}: ${c.mark} is a .ctl-mark element: ${JSON.stringify(marks)}`);
    }
    const want = list.map((c) => c.mark).join("|");
    assert.ok(text.includes(want), `${label}: drawn with its markers in order: wanted ${JSON.stringify(want)} in ${JSON.stringify(text.slice(0, 400))}`);
}

// --- place 6: the checkbox rows ---

for (const [kind, cls] of [["a bundle's name", "bundle"], ["a bundle's id with no name", "noname"], ["a function's name", "fn"], ["a function's description", "desc"]]) {
    test(`redteam: server tools: ${kind} marks bidi isolates, embeddings and overrides`, async () => {
        const row = await curating(() => seqOf("x", BIDI));
        checks(row[cls], cls, BIDI);
    });
    test(`redteam: server tools: ${kind} marks directional marks, zero-width and tag characters`, async () => {
        const row = await curating(() => seqOf("x", INVISIBLE));
        checks(row[cls], cls, INVISIBLE);
    });
}

test("redteam: server tools: a row's name marks control characters and separators", async () => {
    const row = await curating(() => seqOf("x", CONTROLS));
    checks(row.bundle, "bundle", CONTROLS);
    checks(row.desc, "desc", CONTROLS);
});

test("redteam: server tools: a repeated character in a row draws one element per occurrence", async () => {
    const row = await curating((tag) => tag === "bundle" || tag === "desc" ? `x\u202e\u202eend` : tag);
    for (const el of [row.bundle, row.desc]) {
        assert.equal(el.textContent, "x⟨U+202E⟩⟨U+202E⟩end");
        assert.deepEqual([...el.querySelectorAll(".ctl-mark")].map((m) => m.textContent), ["⟨U+202E⟩", "⟨U+202E⟩"]);
    }
});

test("redteam: server tools: a row cannot forge markers or HTML, while a real control beside it is marked", async () => {
    const bad = '<span class="ctl-mark">forged</span> <img src=x> \u202e';
    const row = await curating((tag) => tag === "desc" ? bad : tag);
    assert.equal(row.desc.querySelector("img"), null, "no HTML element from a description");
    assert.deepEqual([...row.desc.querySelectorAll(".ctl-mark")].map((m) => m.textContent), ["⟨U+202E⟩"], "only the real control is a marker");
    assert.ok(row.desc.textContent.includes('<span class="ctl-mark">forged</span>'), `the forged tag is text: ${JSON.stringify(row.desc.textContent)}`);
    assert.ok(!row.desc.textContent.includes("\u202e"));
});

test("redteam: server tools: ticking a box with a leading digit and a control stores the exact id and flattened name", async () => {
    const id = "1\u202e", fn = "2\u200b";
    const bundles = [{ id, name: "b", description: "d", kind: "local", functions: [{ name: fn, description: "d", parameters: {} }] }];
    const w = await loadSidebarWorld({ serverTools: bundles });
    await openSettings(w, "Advanced");
    [...w.shadow.querySelectorAll(".disc-head")].find((b) => /server tools/i.test(b.textContent)).click();
    await w.flush();
    const first = w.shadow.querySelector(".srv-bundle");
    first.querySelector(".srv-bundle-head input").click();
    await w.flush();
    first.querySelector(".srv-fn input").click();
    await w.flush();
    assert.deepEqual(w.syncStore.commanderServerTools, [id], "the exact bundle id");
    assert.deepEqual(w.syncStore.serverToolsOff, ["_1____2_"], "the flattened name: leading digits are escaped too");
});

test("redteam: server tools: a backend error shows control and direction characters visibly", async () => {
    const w = await loadSidebarWorld({ serverTools: () => { throw new Error("down \u202e\u200b\u2066 end"); } });
    await openSettings(w, "Advanced");
    [...w.shadow.querySelectorAll(".disc-head")].find((b) => /server tools/i.test(b.textContent)).click();
    await w.flush();
    const el = w.shadow.querySelector(".hint.err");
    assert.ok(el, "the error is drawn");
    const text = el.textContent;
    for (const [ch, mark] of [["\u202e", "⟨U+202E⟩"], ["\u200b", "⟨U+200B⟩"], ["\u2066", "⟨U+2066⟩"]]) {
        assert.ok(!text.includes(ch), `no raw U+${ch.codePointAt(0).toString(16)}: ${JSON.stringify(text)}`);
        assert.ok(text.includes(mark), `${mark} is drawn: ${JSON.stringify(text)}`);
    }
    assert.ok(!/[\u202e\u200b\u2066]/.test(el.innerHTML), "no raw character in the drawn HTML either");
});
