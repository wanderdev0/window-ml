// A resume note written BEFORE run policies existed (no `kept`) meets the current code: the index accepts it, the
// reducer stores it, and both exports render it without a "kept" line. The upgrade fixture AGENTS.md asks for.
import "./stub-css.mjs";   // export.ts imports a bundled .css — stub it BEFORE the imports below
import test from "node:test";
import assert from "node:assert/strict";
import { SessionIndex } from "../src/session/session-index.ts";
import { onDebug } from "../src/sidebar/debug-reducer.ts";
import { sessionMap } from "../src/sidebar/store.ts";

const { serializeSession } = await import("../src/sidebar/export/export.ts");
const { sessionToJson } = await import("../src/sidebar/export/export-json.ts");

/** What the code BEFORE run policies wrote into a `session-resumed` event: five `dropped` strings, the last one
 *  claiming all approval grants are asked again, and no `kept`. */
const OLD_RESUME_NOTE = {
    kind: "session-resumed", id: "abcd1234-r1", ts: 174_800_000, save: false, session: { hash: "abcd1234", turn: 0 },
    url: "https://new.example/page", fromUrl: "https://old.example/", afterMs: 172_800_000,
    dropped: [
        "live references to elements on the old page",
        "the page's state object",
        "cached fetches",
        "tools a page script defined (functions cannot be stored)",
        "approval grants (consent belongs to the tab it was given in, and is asked again)",
    ],
};

// --- an old resume note under the current code ---

test("an old resume note is accepted by the index, reduced, and exported without a kept line", () => {
    const ix = new SessionIndex({ runtime: "local", spawn: "w1", now: () => 1000 });
    ix.ingest({ kind: "agent", id: "abcd1234", ts: 1, save: false, session: { hash: "abcd1234", turn: 0 }, task: "t", model: "m", maxSteps: 10, config: null }, { tabId: 1, trusted: true });
    assert.equal(ix.ingest(OLD_RESUME_NOTE, { tabId: 1, trusted: true }).accepted, true);

    sessionMap.clear();
    onDebug({ kind: "agent", session: { hash: "abcd1234" }, ts: 1000, task: "t", model: "m" }, "local");
    onDebug(OLD_RESUME_NOTE, "local");
    const s = sessionMap.get("local:abcd1234");
    assert.equal(s.resumes.length, 1);
    assert.equal("kept" in s.resumes[0], false);

    const { md } = serializeSession(s);
    assert.match(md, /did not survive the resume: .*approval grants \(consent belongs/);
    assert.doesNotMatch(md, /kept across the resume/);
    const r = sessionToJson(s).session.resumes[0];
    assert.equal("kept" in r, false);
    assert.equal(r.dropped.length, 5);
});

test("a resume note with kept is reduced and exported with it", () => {
    sessionMap.clear();
    onDebug({ kind: "agent", session: { hash: "abcd1234" }, ts: 1000, task: "t", model: "m" }, "local");
    onDebug({ ...OLD_RESUME_NOTE, kept: ["fetch https://a.example/x"] }, "local");
    const s = sessionMap.get("local:abcd1234");
    assert.deepEqual(s.resumes[0].kept, ["fetch https://a.example/x"]);
    assert.match(serializeSession(s).md, /kept across the resume: fetch https:\/\/a\.example\/x/);
    assert.deepEqual(sessionToJson(s).session.resumes[0].kept, ["fetch https://a.example/x"]);
});

// --- a resume with no tab because its tab shows another page (`tabMoved`) ---

test("a resume with no tab says its tab moved when the note does, and an older note without the field reads as before", () => {
    const { url: _url, ...noTab } = OLD_RESUME_NOTE;
    const exported = (note) => {
        sessionMap.clear();
        onDebug({ kind: "agent", session: { hash: "abcd1234" }, ts: 1000, task: "t", model: "m" }, "local");
        onDebug(note, "local");
        const s = sessionMap.get("local:abcd1234");
        return { md: serializeSession(s).md, json: sessionToJson(s).session.resumes[0] };
    };
    const old = exported(noTab), moved = exported({ ...noTab, tabMoved: true });
    assert.match(old.md, /resumed with no tab \(was https:\/\/old\.example\/\)/);
    assert.equal("tabMoved" in old.json, false);
    assert.match(moved.md, /resumed with no tab: its tab is now on another page \(was https:\/\/old\.example\/\)/);
    assert.equal(moved.json.tabMoved, true);
});

// --- what the run's Python kept (TABLESS_RUN.md, "As built, part 6") ---

test("UPGRADE: a note written before `python` existed reduces and exports with no Python line", () => {
    sessionMap.clear();
    onDebug({ kind: "agent", session: { hash: "abcd1234" }, ts: 1000, task: "t", model: "m" }, "local");
    onDebug(OLD_RESUME_NOTE, "local");
    const s = sessionMap.get("local:abcd1234");
    assert.equal("python" in s.resumes[0], false, "absent stays absent: never read as 'nothing kept'");
    assert.doesNotMatch(serializeSession(s).md, /Python:/);
    assert.equal("python" in sessionToJson(s).session.resumes[0], false);
});

test("a note with `python` is reduced and exported as the divider says it, the time as ISO", () => {
    sessionMap.clear();
    onDebug({ kind: "agent", session: { hash: "abcd1234" }, ts: 1000, task: "t", model: "m" }, "local");
    const python = { reset: { at: Date.UTC(2026, 11, 2, 14, 2), reason: "person", names: ["x", "df", "model", "y"], total: 12 } };
    onDebug({ ...OLD_RESUME_NOTE, python }, "local");
    const s = sessionMap.get("local:abcd1234");
    assert.deepEqual(s.resumes[0].python, python);
    const line = "Python: started fresh at 2026-12-02T14:02:00.000Z, because it was stopped by hand (x, df, model and 9 more)";
    assert.ok(serializeSession(s).md.includes(line));
    assert.equal(sessionToJson(s).session.resumes[0].python, line);
});

test("the index admits each well-formed `python` and refuses a malformed one, whoever sent the note", () => {
    const fresh = () => {
        const ix = new SessionIndex({ runtime: "local", spawn: "w1", now: () => 1000 });
        ix.ingest({ kind: "agent", id: "abcd1234", ts: 1, save: false, session: { hash: "abcd1234", turn: 0 }, task: "t", model: "m", maxSteps: 10, config: null }, { tabId: 1, trusted: true });
        return ix;
    };
    for (const python of [{ kept: { count: 3 } }, { reset: { at: 5, reason: "idle", names: ["x"] } }, { gone: true }])
        assert.equal(fresh().ingest({ ...OLD_RESUME_NOTE, python }, { tabId: 1, trusted: true }).accepted, true, JSON.stringify(python));
    for (const python of [{ reset: { at: 5, reason: "idle", names: [{ toString: 1 }] } }, { kept: { count: -1 } }, { gone: 1 }, "Python: kept"]) {
        for (const trusted of [true, false])
            assert.equal(fresh().ingest({ ...OLD_RESUME_NOTE, python }, { tabId: 1, trusted }).accepted, false, JSON.stringify(python));
    }
});

// --- what the calm view draws of a resume, and what it leaves alone ---

const { resumeLinesShown } = await import("../src/sidebar/transcript/agent-detail.tsx");
const { focusMode } = await import("../src/sidebar/store.ts");
const { resumedNoTabNote } = await import("../src/sw/no-tab.ts");
const { pythonResumeText } = await import("../src/python/ns-reset.ts");

const A = "https://a.example/", B = "https://b.example/";
const KEPT = { kept: { count: 3 } }, RESET = { reset: { at: 1, reason: "tab-closed" } }, GONE = { gone: true };

test("resume lines: the dev view draws all there is, the calm view only a different page and lost Python names", () => {
    const cases = [
        ["no tab", { fromUrl: A }, false, false],
        ["no tab, names kept", { fromUrl: A, python: KEPT }, false, false],
        ["the same page", { url: A, fromUrl: A, python: KEPT }, false, false],
        ["a page, the old one unknown", { url: B }, false, false],
        ["a different page", { url: B, fromUrl: A }, true, false],
        ["a different page, names kept", { url: B, fromUrl: A, python: KEPT }, true, false],
        ["names reset", { url: A, fromUrl: A, python: RESET }, false, true],
        ["names gone, no tab", { fromUrl: A, python: GONE }, false, true],
        ["names lost, the old page unknown", { url: B, python: GONE }, false, true],
        ["a different page and names lost", { url: B, fromUrl: A, python: RESET }, true, true],
    ];
    for (const [name, r, divider, python] of cases) {
        assert.deepEqual(resumeLinesShown(r, true), { divider, python }, `calm: ${name}`);
        assert.deepEqual(resumeLinesShown(r, false), { divider: true, python: !!r.python }, `dev: ${name}`);
    }
});

test("the calm view changes neither export nor the model's note, for each kind of resume", () => {
    const notes = [["ordinary", { python: KEPT }], ["another page", { url: B, python: KEPT }], ["names lost", { python: GONE }]];
    for (const [name, over] of notes) {
        sessionMap.clear();
        onDebug({ kind: "agent", session: { hash: "abcd1234" }, ts: 1000, task: "t", model: "m" }, "local");
        onDebug({ kind: "session-resumed", id: "abcd1234-r1", ts: 2000, save: false, session: { hash: "abcd1234", turn: 0 }, fromUrl: A, afterMs: 60_000, dropped: ["approval grants"], ...over }, "local");
        const read = () => {
            const s = sessionMap.get("local:abcd1234");
            return {
                md: serializeSession(s).md.split("\n").filter((l) => /resume|Python/.test(l)),
                json: sessionToJson(s).session.resumes,
                model: resumedNoTabNote({ fromUrl: A, nsGone: name === "names lost", navigate: false }),
            };
        };
        try {
            focusMode.value = false;
            const dev = read();
            assert.match(dev.md.join("\n"), /resumed (on|with no tab).*after/, name);
            assert.equal(dev.json.length, 1, name);
            const [{ fromUrl, url, python }] = dev.json;
            assert.deepEqual({ fromUrl, url, python }, { fromUrl: A, url: over.url, python: pythonResumeText(over.python) }, name);
            focusMode.value = true;
            assert.deepEqual(read(), dev, name);
        } finally { focusMode.value = false; }
    }
});
