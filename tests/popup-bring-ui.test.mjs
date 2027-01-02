// popup-bring-ui.test.mjs — "Bring a session here" as the toolbar popup draws it (src/popup/site-bring.tsx): the row and
// its count, the list, the token a move carries, and what is shown when the worker refuses. The worker's side is
// tests/adopt-by-run.test.mjs, section Q; the list's own search and rows are tests/card-bring.test.mjs.
//
// The popup bundle runs in jsdom over the scriptable mock `chrome` of helpers-popup-fixture.mjs.
import { test } from "node:test";
import assert from "node:assert/strict";
import { sameNode } from "./same-node.mjs";
import { byId, click, loadPopup, tipOf } from "./helpers-popup-fixture.mjs";

const ORIGIN = "https://site.example";
const NOTE = "A session you bring here may work on this page. The site itself still can't use window.ml.";
const QUEUED = "The session is running: it moves to this tab when its current step ends.";
const ROWS = [
    { hash: "a1", title: "Summarise the pricing table", url: "https://shop.example.com/pricing", lastTs: 1000, held: true },
    { hash: "b2", title: "Watch the build log", url: "https://ci.example.com/b", lastTs: 2000, held: true, running: true },
    { hash: "c3", title: "Read the release notes", url: "https://docs.example.net/r", lastTs: 3000, held: false },
];

/** A LIST_BRINGABLE that answers t1, t2, … in turn, with `over` merged into the data. */
const lists = (over = {}) => {
    let n = 0;
    return () => ({ data: { token: `t${++n}`, site: ORIGIN, sessions: ROWS, ...over } });
};
const open = async (opts = {}) => {
    const p = await loadPopup({ ...opts, answers: { LIST_BRINGABLE: lists(), ...opts.answers } });
    return p;
};
const row = (p) => byId(p, "siteBring");
const body = (p) => byId(p, "siteBringBody");
const titles = (p) => [...body(p).querySelectorAll(".card-bring-row .cmp-model-row-name")].map((e) => e.textContent);
const count = (p) => row(p).querySelector(".st-count").textContent;
const pick = (p, title) => [...body(p).querySelectorAll(".card-bring-row")].find((b) => b.textContent.includes(title));
const notes = (p) => [...body(p).querySelectorAll(".st-bring-warn")];
const err = (p) => notes(p).map((e) => e.textContent);
const before = (a, b) => !!(a.compareDocumentPosition(b) & a.ownerDocument.defaultView.Node.DOCUMENT_POSITION_FOLLOWING);

// --- the row, its count, and opening it ---

test("popup bring: opening the popup asks for the list once, and the row shows the count", async () => {
    const p = await open();
    assert.equal(p.payloads("LIST_BRINGABLE").length, 1);
    assert.deepEqual(p.payloads("LIST_BRINGABLE"), [undefined], "the message names no tab");
    assert.equal(row(p).querySelector(".st-bring-t").textContent, "Bring a session here");
    assert.equal(count(p), "3");
});

test("popup bring: the row opens and shuts the list, and says which", async () => {
    const p = await open();
    assert.equal(row(p).getAttribute("aria-expanded"), "false");
    assert.ok(body(p).classList.contains("shut"));
    await click(p, row(p));
    assert.equal(row(p).getAttribute("aria-expanded"), "true");
    assert.ok(!body(p).classList.contains("shut"));
    assert.deepEqual(titles(p), ROWS.map((r) => r.title));
    await click(p, row(p));
    assert.equal(row(p).getAttribute("aria-expanded"), "false");
    assert.ok(body(p).classList.contains("shut"));
    assert.equal(p.payloads("LIST_BRINGABLE").length, 1, "opening asks nothing new");
});

test("popup bring: opening a list long enough to search puts the focus in its search box", async () => {
    const sessions = Array.from({ length: 7 }, (_, i) => ({ ...ROWS[0], hash: `s${i}`, title: `Session ${i}` }));
    const p = await open({ answers: { LIST_BRINGABLE: lists({ sessions }) } });
    await click(p, row(p), 3);
    const box = body(p).querySelector(".card-bring-search");
    assert.ok(box, "control: the box is drawn");
    sameNode(p.doc.activeElement, box);
});

test("popup bring: a session's age is one unit", async () => {
    const p = await open({ answers: { LIST_BRINGABLE: lists({ sessions: [{ ...ROWS[0], lastTs: Date.now() - 608_000 }] }) } });
    await click(p, row(p));
    assert.equal(body(p).querySelector(".card-bring-meta").textContent, "shop.example.com · 10m ago");
});

test("popup bring: the row is there for a denied site and an allowed one, and absent on a tab with no site", async () => {
    for (const decision of ["denied", "always", "session", "unknown"]) {
        const p = await open({ site: { decision } });
        assert.ok(row(p), decision);
    }
    const p = await open({ tabUrl: "chrome://extensions/" });
    sameNode(row(p), null);
    assert.equal(p.payloads("LIST_BRINGABLE").length, 0);
});

test("popup bring: the note about the site is shown only where the site is not allowed", async () => {
    for (const [decision, shown, presence] of [["unknown", true, "hidden"], ["unknown", true, "ask"], ["denied", true], ["always", false], ["session", false]]) {
        const p = await open({ site: { decision, ...(presence ? { presence } : {}) } });
        if (presence) assert.equal(byId(p, "siteState").textContent, presence === "ask" ? "Can ask" : "Off", "control: the level the card shows");
        await click(p, row(p));
        assert.equal(body(p).querySelector(".st-bring-note")?.textContent ?? null, shown ? NOTE : null, decision);
    }
});

// --- a move ---

test("popup bring: a move carries the token of the list its row came from, and a move made closes the popup", async () => {
    const p = await open({ answers: { MOVE_RUN: () => ({ data: true }) } });
    await click(p, row(p));
    await click(p, pick(p, "Summarise"), 3);
    assert.deepEqual(p.payloads("MOVE_RUN"), [{ runId: "a1", token: "t1" }]);
    assert.equal(p.closed.value, true);
});

test("popup bring: a refused move shows the worker's sentence and asks for a new list, whose token the next move carries", async () => {
    let n = 0;
    const REFUSED = "The tab changed, so no session was brought here. Choose again.";
    const p = await open({ answers: { MOVE_RUN: () => (n++ ? { data: true } : { error: REFUSED }) } });
    await click(p, row(p));
    await click(p, pick(p, "Summarise"), 5);
    assert.equal(p.payloads("LIST_BRINGABLE").length, 2);
    assert.deepEqual(err(p), [REFUSED], "kept on screen over the new list");
    assert.equal(p.closed.value, false);
    await click(p, pick(p, "Read the release"), 5);
    assert.deepEqual(p.payloads("MOVE_RUN").at(-1), { runId: "c3", token: "t2" });
    assert.equal(p.closed.value, true);
});

test("popup bring: after a refused move the rows are the new list's", async () => {
    let n = 0;
    const p = await open({ answers: {
        LIST_BRINGABLE: () => ({ data: { token: `t${++n}`, site: ORIGIN, sessions: n > 1 ? ROWS.slice(1) : ROWS } }),
        MOVE_RUN: () => ({ error: "The session is gone." }),
    } });
    await click(p, row(p));
    assert.deepEqual(titles(p), ROWS.map((r) => r.title));
    await click(p, pick(p, "Summarise"), 5);
    assert.deepEqual(titles(p), ROWS.slice(1).map((r) => r.title));
    assert.equal(count(p), "2");
});

test("popup bring: when the tab went to another site, a refused move's card shows that site with its list, and the next move works", async () => {
    let n = 0;
    const NOW = "https://elsewhere.example", REFUSED = "The tab changed, so no session was brought here. Choose again.";
    const p = await open({ answers: {
        LIST_BRINGABLE: () => ({ data: { token: `t${++n}`, site: n > 1 ? NOW : ORIGIN, sessions: ROWS } }),
        MOVE_RUN: (m) => ((m.payload ?? m).token === "t2" ? { data: true } : { error: REFUSED }),
    } });
    await click(p, row(p));
    p.goTo(`${NOW}/x`);
    await click(p, pick(p, "Summarise"), 12);
    assert.equal(byId(p, "siteOrigin").textContent, NOW);
    assert.equal(p.payloads("SITE_ACCESS").at(-1)?.origin, NOW, "its access is read again");
    assert.deepEqual([err(p), titles(p), row(p).getAttribute("aria-expanded")], [[REFUSED], ROWS.map((r) => r.title), "true"]);
    await click(p, pick(p, "Read the release"), 5);
    assert.deepEqual(p.payloads("MOVE_RUN").at(-1), { runId: "c3", token: "t2" });
});

test("popup bring: while the new list is on its way nothing in the list can be used, and only one is asked for", async () => {
    let n = 0;
    const p = await open({ answers: {
        LIST_BRINGABLE: () => ({ data: { token: `t${++n}`, site: ORIGIN, sessions: ROWS }, delay: n > 1 ? 200 : 0 }),
        MOVE_RUN: () => ({ error: "no" }),
    } });
    await click(p, row(p));
    await click(p, pick(p, "Summarise"), 3);
    assert.ok(pick(p, "Summarise").closest("[inert]"), "inert until the answer");
    assert.equal(p.payloads("LIST_BRINGABLE").length, 2);
    await p.flush(30);
    sameNode(pick(p, "Summarise").closest("[inert]"), null);
});

test("popup bring: a refusal stays on screen when the new list is an error too", async () => {
    let n = 0;
    const p = await open({ answers: {
        LIST_BRINGABLE: () => (n++ ? { error: "That page cannot take a session." } : { data: { token: "t1", site: ORIGIN, sessions: ROWS } }),
        MOVE_RUN: () => ({ error: "The session is gone." }),
    } });
    await click(p, row(p));
    await click(p, pick(p, "Summarise"), 5);
    assert.deepEqual(err(p), ["The session is gone.", "That page cannot take a session."]);
    assert.deepEqual(titles(p), []);
});

test("popup bring: a queued move shows the worker's sentence and closes the popup after 2.5 s", async () => {
    const p = await open({ fastTimers: true, answers: { MOVE_RUN: () => ({ data: { queued: QUEUED } }) } });
    await click(p, row(p));
    await click(p, pick(p, "Watch the build"), 1);
    assert.ok(body(p).textContent.includes(QUEUED));
    assert.deepEqual(err(p), []);
    assert.equal(p.closed.value, false);
    await p.flush(8);
    assert.ok(p.timers.includes(2500));
    assert.equal(p.closed.value, true);
    assert.equal(p.payloads("LIST_BRINGABLE").length, 1);
});

test("popup bring: shutting the list after a queued move still closes the popup", async () => {
    const p = await open({ fastTimers: true, answers: { MOVE_RUN: () => ({ data: { queued: QUEUED } }) } });
    await click(p, row(p));
    await click(p, pick(p, "Watch the build"), 1);
    assert.equal(p.closed.value, false);
    await click(p, row(p), 1);
    assert.equal(row(p).getAttribute("aria-expanded"), "false");
    await p.flush(8);
    assert.equal(p.closed.value, true);
});

// --- a refusal is a note above the list ---

test("popup bring: a refused move's note comes before the search box and the rows, and says its sentence once", async () => {
    const sessions = Array.from({ length: 7 }, (_, i) => ({ ...ROWS[0], hash: `s${i}`, title: `Session ${i}` }));
    const REFUSED = "The tab changed, so no session was brought here. Choose again.";
    const p = await open({ answers: { LIST_BRINGABLE: lists({ sessions }), MOVE_RUN: () => ({ error: REFUSED }) } });
    await click(p, row(p));
    await click(p, pick(p, "Session 3"), 5);
    const [note] = notes(p);
    assert.ok(note, "the note is drawn");
    assert.equal(note.getAttribute("role"), "status");
    assert.ok(note.querySelector("svg"), "with its icon");
    assert.ok(before(note, body(p).querySelector(".card-bring-search")), "before the search box");
    assert.ok(before(note, body(p).querySelector(".card-bring-row")), "before the rows");
    assert.equal(body(p).textContent.split(REFUSED).length - 1, 1);
});

test("popup bring: a refused move and a list error are the same note, and neither is the card's red line", async () => {
    for (const answers of [{ MOVE_RUN: () => ({ error: "no" }) }, { LIST_BRINGABLE: () => ({ error: "no" }) }]) {
        const p = await open({ answers });
        await click(p, row(p));
        if (answers.MOVE_RUN) await click(p, pick(p, "Summarise"), 5);
        assert.deepEqual(notes(p).map((n) => [n.textContent, n.getAttribute("role"), !!n.querySelector("svg")]), [["no", "status", true]]);
        sameNode(p.doc.querySelector(".card-cmp-err"), null);
    }
});

// --- what is not a list ---

test("popup bring: a list error draws its sentence and no rows and no count", async () => {
    const p = await open({ answers: { LIST_BRINGABLE: () => ({ error: "This tab is covered by privacy mode." }) } });
    await click(p, row(p));
    assert.deepEqual(err(p), ["This tab is covered by privacy mode."]);
    assert.deepEqual(titles(p), []);
    assert.equal(count(p), "");
});

test("popup bring: a list made for another site draws no rows and no count", async () => {
    const p = await open({ answers: { LIST_BRINGABLE: lists({ site: "https://elsewhere.example" }) } });
    await click(p, row(p));
    assert.deepEqual(titles(p), []);
    assert.equal(count(p), "");
    assert.deepEqual(err(p), ["The tab changed. Close this popup and open it again."]);
    sameNode(body(p).querySelector(".card-bring-list"), null);
});

test("popup bring: no session to bring says so, with no count", async () => {
    const p = await open({ answers: { LIST_BRINGABLE: lists({ sessions: [] }) } });
    assert.equal(count(p), "");
    await click(p, row(p));
    assert.equal(body(p).querySelector(".card-bring-empty").textContent, "No other session to bring here.");
});

// --- text from outside ---

test("popup bring: a title and a URL with markup stay text, in the row and in its tooltip", async () => {
    const title = "<img src=x onerror=1> [a](https://evil.example) **b**";
    const p = await open({ answers: { LIST_BRINGABLE: lists({ sessions: [{ hash: "x", title, url: "https://z.example/[l](https://evil.example)", lastTs: 1, held: false }] }) } });
    await click(p, row(p));
    assert.deepEqual(titles(p), [title]);
    sameNode(body(p).querySelector("img"), null);
    sameNode(body(p).querySelector("a"), null);
    assert.equal(await tipOf(p, pick(p, "evil")), "https://z.example/[l](https://evil.example)");
});
