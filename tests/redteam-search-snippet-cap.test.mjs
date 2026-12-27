// redteam-search-snippet-cap.test.mjs — a session search's archived row (session-commands.ts sessions.search →
// listArchived): the match.snippet is cut at both ends by SQLite's FTS5 snippet() in src/archive/db.ts (tokens on
// either side, '…' where truncated) before the row leaves the worker through the row scrub (sw-sessions.ts shownRow →
// sw-scrub.ts forRow → rowForEgress), which masks whole registered values. Driven through the real search handler,
// the real archive database and the real row scrub.
//
// The property: no part of a registered value is in the search row's match.snippet, including when the snippet window
// starts or ends inside the value. Every row keeps a positive control: the match is marked, the row arrived, and a
// value whole inside the snippet leaves the mask marker, so "sent nothing" and "sent the row unmarked" both fail.
// testslot.box never
import { test } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import init from "@sqlite.org/sqlite-wasm";
import { wasmDb, migrate, prepareSession, writeSession, listArchived } from "../src/archive/db.ts";
import { SessionIndex } from "../src/session/session-index.ts";
import { createCommandHandler } from "../src/session/session-commands.ts";
import { _setRegistryForTest } from "../src/sw/sw-secret-registry.ts";
import { forRow } from "../src/sw/sw-scrub.ts";

const sqlite3 = await init();
const fresh = () => { const raw = new sqlite3.oo1.DB(":memory:"); const db = wasmDb(raw); migrate(db); db.raw = raw; return db; };

const T = { timeout: 30000 };
// Generated, lowercase hex around a hyphen: two tokens, so the snippet window's end can fall between them.
const VALUE = `${randomBytes(6).toString("hex")}-${randomBytes(6).toString("hex")}`;
const NAME = "API_TOKEN";
const MARK = `[REDACTED:${NAME}]`;

/** Whether a text carries any 4-character run of the value (the snippet keeps one of its tokens). */
const carriesPart = (text) => {
    for (let i = 0; i + 4 <= VALUE.length; i++) if (String(text).includes(VALUE.slice(i, i + 4))) return true;
    return false;
};

/** The archived row a search returns for one session whose agent task is `text`; `onDb` reads the archive before the
 *  registry is set. */
async function searchRow(text, onDb) {
    const db = fresh();
    const hash = "snip0001";
    const summary = { id: { runtime: "local", hash }, kind: "agent", status: "done", task: "t", createdTs: 90, lastTs: 100, pendingApprovals: 0, saved: true };
    const events = [
        { kind: "agent", id: hash, ts: 1, session: { hash, turn: 0 }, task: text },
        { kind: "agent-result", id: hash, ts: 2, session: { hash, turn: 0 }, summary: "done", steps: 1, hitCap: false },
    ];
    writeSession(db, await prepareSession({ summary, events, history: { kind: "agent", messages: [] }, bytes: 1 }), 5000);
    onDb?.(db);
    _setRegistryForTest([{ name: NAME, value: VALUE }]);
    try {
        const index = new SessionIndex({ runtime: "local", spawn: "w" });
        const run = createCommandHandler({ runtime: "local", index, listArchived: async (o) => listArchived(db, o), shownRow: (r) => forRow(r) });
        const r = await run({ type: "sessions.search", runtime: "local", query: "needle" });
        assert.ok(r.ok, `positive control: the search is answered, got ${JSON.stringify(r)}`);
        const row = r.data.sessions.find((s) => s.id.hash === hash);
        assert.ok(row?.archived, `positive control: the archived row is in the results, got ${JSON.stringify(r.data.sessions)}`);
        assert.ok(row.match?.snippet?.includes("«needle»"), `positive control: the row carries the match marked, got ${JSON.stringify(row)}`);
        return row.match.snippet;
    } finally { _setRegistryForTest([]); }
}

// --- the snippet window's start falls inside the value ---

// guards: a registered value the snippet window's start divides leaves no part of it in the search row's match.snippet.
test("a search snippet whose start is cut inside a registered value carries no part of the value", T, async () => {
    // Twelve tokens before the match: the value's two tokens and ten filler tokens. The window keeps the value's second token.
    const filler = Array.from({ length: 10 }, (_, i) => `fa${i}`).join(" ");
    const snippet = await searchRow(`${VALUE} ${filler} needle`);
    assert.ok(snippet.includes("fa9"), `positive control: the window reaches the filler beside the value, got ${JSON.stringify(snippet)}`);
    assert.equal(carriesPart(snippet), false, `a part of the registered value is in the search snippet: ${JSON.stringify(snippet)}`);
});

// --- the snippet window's end falls inside the value ---

// guards: a registered value the snippet window's end divides leaves no part of it in the search row's match.snippet.
test("a search snippet whose end is cut inside a registered value carries no part of the value", T, async () => {
    // Seven filler tokens then the value after the match: the window keeps the value's first token and an ellipsis.
    const filler = Array.from({ length: 7 }, (_, i) => `fb${i}`).join(" ");
    const snippet = await searchRow(`needle ${filler} ${VALUE}`);
    assert.ok(snippet.includes("fb6"), `positive control: the window reaches the filler beside the value, got ${JSON.stringify(snippet)}`);
    assert.equal(carriesPart(snippet), false, `a part of the registered value is in the search snippet: ${JSON.stringify(snippet)}`);
});

// pin: a search snippet holding a registered value whole carries the marker.
test("control: a search snippet that holds a registered value whole carries the marker", T, async () => {
    const snippet = await searchRow(`start ${VALUE} needle end`);
    assert.equal(carriesPart(snippet), false, `the value is in the search snippet: ${JSON.stringify(snippet)}`);
    assert.ok(snippet.includes(MARK), `the value is replaced by its marker: ${JSON.stringify(snippet)}`);
});

// --- the archive's 8,000-character cap ends inside the value ---

// guards: a search snippet that reaches the end of an event's text kept at the archive's 8,000-character cap carries no part of a value the cap divided.
test("a search snippet that reaches the end of a text kept at the archive's cap carries no part of a value the cap divided", T, async () => {
    const CAP = 8000, HEAD = 10;
    // The indexed text of the first event is its strings joined: the kind, the hash twice, then the task.
    const before = CAP - HEAD - "agent snip0001 snip0001 ".length - " needle ".length;
    let pad = "";
    while (pad.length + 3 <= before) pad += "pa ";
    pad += "x".repeat(before - pad.length);
    let indexed = "";
    const snippet = await searchRow(`${pad} needle ${VALUE}`, (db) => { indexed = String(db.selectObjects("SELECT text FROM event_text ORDER BY pos LIMIT 1")[0].text); });
    assert.equal(indexed.length, CAP, "positive control: the archive kept the event's text at its cap");
    assert.ok(indexed.endsWith(VALUE.slice(0, HEAD)), `positive control: the cap divided the registered value, got ${JSON.stringify(indexed.slice(-20))}`);
    assert.ok(snippet.includes("xx") && snippet.includes("«needle»"), `positive control: the snippet reaches the tail beside the value, got ${JSON.stringify(snippet)}`);
    assert.equal(carriesPart(snippet), false, `a part of the registered value is in the search snippet: ${JSON.stringify(snippet)}`);
});

// pin: a short event's snippet that reaches the end of its text stays whole.
test("control: a short event's snippet that reaches the end of its text stays whole", T, async () => {
    const snippet = await searchRow("alpha beta needle");
    assert.ok(snippet.endsWith("«needle»"), `positive control: the snippet keeps its true end, got ${JSON.stringify(snippet)}`);
    assert.equal(snippet.includes("…"), false, `an uncut snippet carries no cut mark: ${JSON.stringify(snippet)}`);
});

// --- overlapping forms at the snippet's cut start ---

/** Whether any run of three characters of any of `values` is in `text`. */
const leavesPart = (text, values) => values.some((v) => {
    for (let i = 0; i + 3 <= v.length; i++) if (String(text).includes(v.slice(i, i + 3))) return true;
    return false;
});

/** The match snippet of a search row with `snippet` as its match, with `entries` registered. */
function maskedSnippet(snippet, entries) {
    _setRegistryForTest(entries);
    try {
        const row = forRow({ id: { runtime: "local", hash: "snipb001" }, kind: "agent", status: "done", task: "t", createdTs: 1, lastTs: 2, pendingApprovals: 0, match: { snippet } });
        return row?.match?.snippet;
    } finally { _setRegistryForTest([]); }
}

// guards: three registered values overlapping at the snippet's cut start, one starting inside a form that straddles the edge, leave no part of any value at the start.
test("a search snippet whose cut start is crossed by overlapping registered values leaves no part of any of them", T, () => {
    const values = ["vvwxyzab", "abcdefgh", "defghijk"];
    const out = maskedSnippet("…zabcdefghijk QQ", values.map((value, i) => ({ name: `V${i}`, value })));
    assert.ok(out?.startsWith("…") && out.includes("QQ"), `positive control: the snippet arrives with its cut mark and its text, got ${JSON.stringify(out)}`);
    assert.equal(leavesPart(out, values), false, `a part of a registered value is left at the start: ${JSON.stringify(out)}`);
});

// guards: a periodic registered value overlapping itself across the snippet's cut start leaves no part of it at the start.
test("a search snippet whose cut start divides a periodic registered value leaves no part of it at the start", T, () => {
    const out = maskedSnippet("…abcdabcdabcdabcd QQ", [{ name: "P", value: "abcdabcdabcd" }]);
    assert.ok(out?.startsWith("…") && out.includes("QQ"), `positive control: the snippet arrives with its cut mark and its text, got ${JSON.stringify(out)}`);
    assert.equal(leavesPart(out, ["abcdabcdabcd"]), false, `a part of the registered value is left at the start: ${JSON.stringify(out)}`);
});
