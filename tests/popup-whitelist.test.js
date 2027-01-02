// tests/popup-whitelist.test.js — the toolbar popup's "This site" card and what waits for the person: the popup does not
// edit the self-approval list (slice 3, Q14: it is the strongest grant, and the popup is the one-click surface), and it
// shows the current site's agent level on a line of its own.
//
// The popup bundle is loaded into jsdom over the real popup.html, with a chrome mock that answers what the popup asks at
// load (storage, SITE_ACCESS for the current tab's origin) and nothing else.
const { before, test } = require("node:test");
const assert = require("node:assert");
const { sameNodeLoose } = require("./same-node.mjs");

/** The popup in jsdom (tests/helpers-popup-fixture.mjs): its active tab at `tabUrl`, the worker's answers by message type. */
const loadPopup = async (opts) => (await import("./helpers-popup-fixture.mjs")).loadPopup(opts);
/** The helpers that know where things are in the popup's DOM. */
let at;
before(async () => { at = await import("./helpers-popup-fixture.mjs"); });

// --- the self-approval list is edited in DevTools Settings only ---

test("popup: there is no self-approval editor, and nothing the popup does at load writes the old sync whitelist", async () => {
    const p = await loadPopup();
    for (const id of ["permDomain", "permAdd", "permList", "permUncovered"]) sameNodeLoose(p.doc.getElementById(id), null, id);
    assert.doesNotMatch(p.doc.body.textContent, /Trusted domains/);
    assert.equal("pageApprovalDomains" in p.syncStore, false);
    assert.ok(!p.sent.some((m) => m.type === "SITE_ACCESS" && m.payload?.edit?.op === "selfApprove"), "the popup never edits the self-approval list");
});

// --- "This site": the agents line ---

const OFF = "", ASK = "Each start asks you first.", ALWAYS = "Starts agents without asking.";

/** [decision, levels, implied, the pill, the access note, the agents line (null while it is shut)]. */
const CASES = [
    ["always", { use: "always", agents: "off", selfApprove: false }, false, "Allowed", "", { chosen: "off", says: OFF }],
    ["always", { use: "always", agents: "ask", selfApprove: false }, false, "Allowed", "", { chosen: "ask", says: ASK }],
    ["session", { use: "session", agents: "always", selfApprove: false }, false, "This session", "Until the browser restarts.", { chosen: "always", says: ALWAYS }],
    ["always", { use: "always", agents: "denied", selfApprove: false }, false, "Allowed", "", { chosen: null, says: "Denied: it can't ask. Stop denying" }],
    ["always", { use: "always", agents: "always", selfApprove: true }, true, "Allowed", "", { chosen: null, says: "Approves its own actions. Set in DevTools Settings → Permissions." }],
    ["denied", { use: "denied", agents: "off", selfApprove: false }, false, "Denied", "Refused, and it can't ask again. Stop denying", null],
    ["unknown", { use: "unknown", agents: "off", selfApprove: false }, false, "Off", "Its calls are refused, and it sees nothing of window.ml. Let it ask · Deny", null],
];

test("popup: This site shows the agent level on its own line, shut while the site itself is not allowed", async () => {
    for (const [decision, levels, implied, pill, note, agents] of CASES) {
        const p = await loadPopup({ site: { decision, levels, ...(implied ? { implied } : {}) } });
        const label = `${decision}/${levels.agents}/${levels.selfApprove}`;
        assert.equal(at.byId(p, "siteOrigin").textContent, "https://site.example", label);
        const shows = at.siteShows(p);
        assert.deepEqual([shows.pill, shows.note, shows.agents], [pill, note, agents], label);
        // Off takes every grant away, self-approval included, so an approval it implies is revocable here too.
        if (implied) assert.ok(at.radio(p, "access", "unknown"), label);
    }
});

test("popup: no user-facing line in This site uses an em-dash", async () => {
    for (const [decision, levels, implied] of CASES) {
        const p = await loadPopup({ site: { decision, levels, ...(implied ? { implied } : {}) } });
        assert.doesNotMatch(p.doc.getElementById("siteAccess").textContent, /—/);
    }
});

// --- "This site": the agents choice (slice 3 PR 3) ---

test("popup: each agent level is a choice between off, ask and always, or Stop denying, and each sends the agents edit for this origin with the level it names", async () => {
    for (const [decision, levels, implied, , , agents] of CASES) {
        const label = `${decision}/${levels.agents}/${levels.selfApprove}`;
        const p = await loadPopup({ site: { decision, levels, ...(implied ? { implied } : {}) } });
        // None with the agents line shut (the site may not use window.ml), and none while the site approves its own actions.
        const offered = [...p.doc.querySelectorAll('#siteAgents [data-seg="agents"] [data-v], #siteAgentsUndeny')].map((b) => b.textContent);
        const expected = agents === null || levels.selfApprove ? [] : levels.agents === "denied" ? ["Stop denying"] : ["Off", "Ask", "Always"];
        assert.deepEqual(offered, expected, label);
        for (const text of expected) {
            const level = text === "Stop denying" ? "off" : text.toLowerCase();
            if (level === levels.agents) continue;   // the chosen one again is no edit
            const q = await loadPopup({ site: { decision, levels } });
            await at.click(q, [...q.doc.querySelectorAll('#siteAgents [data-seg="agents"] [data-v], #siteAgentsUndeny')].find((b) => b.textContent === text), 5);
            const edits = q.sent.filter((m) => m.type === "SITE_ACCESS" && m.payload?.edit).map((m) => m.payload.edit);
            assert.deepEqual(edits, [{ op: "agents", origin: "https://site.example", level }], `${label}: ${text}`);
        }
    }
});

// --- "Waiting for you": this tab's start asks ---

test("popup: nothing waiting hides the block; each start ask on this tab is a row naming the origin, asked for this tab", async () => {
    const empty = await loadPopup({ site: { decision: "always", levels: { use: "always", agents: "ask", selfApprove: false } } });
    assert.equal(empty.doc.getElementById("waiting").hidden, true);
    assert.deepEqual(empty.sent.filter((m) => m.type === "START_ASKS").map((m) => m.payload), [{ tabId: 1 }]);

    const asks = [{ requestId: "q1", origin: "https://site.example", since: 1 }, { requestId: "q2", origin: "https://other.example", since: 2 }];
    const p = await loadPopup({ startAsks: () => ({ asks }) });
    assert.equal(p.doc.getElementById("waiting").hidden, false);
    const rows = [...p.doc.querySelectorAll("#waitingList .wait-row")];
    assert.deepEqual(rows.map((r) => r.querySelector(".hint").textContent), [
        "An agent start from https://site.example is waiting on this tab.",
        "An agent start from https://other.example is waiting on this tab.",
    ]);
    assert.deepEqual(rows.map((r) => r.querySelector("code").textContent), ["https://site.example", "https://other.example"]);
    for (const r of rows) assert.equal(r.querySelector("button").textContent, "Show");
    assert.doesNotMatch(p.doc.getElementById("waiting").textContent, /—/);
});

test("popup: Show asks the worker to show that ask on this tab; the popup closes when it did, and redraws when the ask is gone", async () => {
    const ask = { requestId: "q1", origin: "https://site.example", since: 1 };
    const shown = await loadPopup({ startAsks: (pl) => (pl.show ? { asks: [ask], shown: true } : { asks: [ask] }) });
    shown.doc.querySelector("#waitingList button").click();
    await shown.flush();
    assert.deepEqual(shown.sent.filter((m) => m.type === "START_ASKS").map((m) => m.payload), [{ tabId: 1 }, { tabId: 1, show: "q1" }]);
    assert.equal(shown.closed.value, true);

    // Answered or expired between the popup opening and the click: nothing shows, the block empties, the popup stays.
    const gone = await loadPopup({ startAsks: (pl) => (pl.show ? { asks: [], shown: false } : { asks: [ask] }) });
    gone.doc.querySelector("#waitingList button").click();
    await gone.flush();
    assert.equal(gone.closed.value, false);
    assert.equal(gone.doc.getElementById("waiting").hidden, true);
});

// --- "Waiting for you": sites asking for access (ml.requestAccess) ---

/** A waiting request as ACCESS_REQUESTS lists one. */
const req = (o) => ({ domain: "site.example", agents: false, at: Date.now() - 60000, state: "pending", asks: 1, allowed: false, ...o });
/** The decisions the popup sent, in order. */
const decisions = (p) => p.sent.filter((m) => m.type === "ACCESS_REQUESTS" && m.payload?.decision).map((m) => m.payload);

test("popup: a site asking for access is a row above the start asks; its reason is quoted as text, and asking for agents is an unticked box", async () => {
    const r = req({ origin: "https://asker.example", kind: "access", agents: true, reason: "<b>trust me</b>" });
    const p = await loadPopup({ accessRequests: () => ({ requests: [r] }), startAsks: () => ({ asks: [{ requestId: "q1", origin: "https://site.example", since: 1 }] }) });
    assert.equal(p.doc.getElementById("waiting").hidden, false);
    const rows = [...p.doc.querySelectorAll("#waitingList > div")].map((d) => d.className);
    assert.deepEqual(rows, ["req-row", "wait-row"], "the request first, then the start ask");
    const row = p.doc.querySelector(".req-row");
    assert.equal(row.querySelector(".hint").textContent, "https://asker.example asks to use window.ml and to start agents.");
    assert.equal(row.querySelector(".site-says").textContent, "The site says: “<b>trust me</b>”");
    sameNodeLoose(row.querySelector(".site-says b"), null, "the site's words never become markup");
    const box = row.querySelector(".req-check input");
    assert.equal(box.checked, false);
    assert.deepEqual([...row.querySelectorAll(".req-buttons button")].map((b) => b.textContent), ["Allow until browser restarts", "Always allow", "Deny"]);
});

test("popup: Allow until browser restarts, Always allow (with the agents box) and Deny each send that decision for the request's origin", async () => {
    const r = req({ origin: "https://asker.example", kind: "access", agents: true });
    const click = async (text, tick = false) => {
        const p = await loadPopup({ accessRequests: (pl) => ({ requests: pl.decision ? [] : [r] }) });
        if (tick) await at.click(p, p.doc.querySelector(".req-check input"));
        [...p.doc.querySelectorAll(".req-buttons button")].find((b) => b.textContent === text).click();
        await p.flush();
        assert.equal(p.doc.getElementById("waiting").hidden, true, `${text}: answered, the block empties`);
        return decisions(p);
    };
    assert.deepEqual(await click("Allow until browser restarts"), [{ origin: "https://asker.example", decision: { kind: "access", answer: "session", agents: false } }]);
    assert.deepEqual(await click("Always allow", true), [{ origin: "https://asker.example", decision: { kind: "access", answer: "always", agents: true } }]);
    assert.deepEqual(await click("Deny"), [{ origin: "https://asker.example", decision: { kind: "access", answer: "deny" } }]);
});

test("popup: a site already allowed that asks for agents gets Let it start agents and Deny, with no box", async () => {
    const r = req({ origin: "https://asker.example", kind: "access", agents: true, allowed: true });
    const p = await loadPopup({ accessRequests: (pl) => ({ requests: pl.decision ? [] : [r] }) });
    sameNodeLoose(p.doc.querySelector(".req-check"), null);
    assert.deepEqual([...p.doc.querySelectorAll(".req-buttons button")].map((b) => b.textContent), ["Let it start agents", "Deny"]);
    p.doc.querySelector(".req-buttons button").click();
    await p.flush();
    assert.deepEqual(decisions(p), [{ origin: "https://asker.example", decision: { kind: "access", answer: "agents" } }]);
});

test("popup: self-approval is never one click: Review… opens the confirmation, whose Allow is disabled for a second", async () => {
    const r = req({ origin: "https://asker.example", kind: "selfApprove", reason: "my own tool" });
    const p = await loadPopup({ accessRequests: (pl) => ({ requests: pl.decision ? [] : [r] }) });
    const dlg = p.doc.getElementById("selfApproveDialog");
    assert.equal(dlg.hidden, true);
    assert.equal(p.doc.querySelector(".req-row .hint").textContent, "https://asker.example asks to approve its own actions.");
    assert.deepEqual([...p.doc.querySelectorAll(".req-buttons button")].map((b) => b.textContent), ["Review…"]);
    await at.click(p, p.doc.querySelector(".req-buttons button"));
    assert.equal(dlg.hidden, false);
    assert.equal(p.doc.getElementById("selfApproveOrigin").textContent, "https://asker.example wants to approve its own actions.");
    assert.equal(p.doc.getElementById("selfApproveSays").textContent, "The site says: “my own tool”");
    const allow = p.doc.getElementById("selfApproveAllow");
    assert.equal(allow.disabled, true, "Allow is disabled as the dialog opens");
    assert.deepEqual(decisions(p), [], "opening the confirmation decides nothing");
    await new Promise((res) => setTimeout(res, 1100));
    await p.flush(1);
    assert.equal(allow.disabled, false);
    allow.click();
    await p.flush();
    assert.equal(dlg.hidden, true);
    assert.deepEqual(decisions(p), [{ origin: "https://asker.example", decision: { kind: "selfApprove", answer: "allow" } }]);

    const q = await loadPopup({ accessRequests: (pl) => ({ requests: pl.decision ? [] : [r] }) });
    await at.click(q, q.doc.querySelector(".req-buttons button"));
    q.doc.getElementById("selfApproveDeny").click();
    await q.flush();
    assert.deepEqual(decisions(q), [{ origin: "https://asker.example", decision: { kind: "selfApprove", answer: "deny" } }]);
});

// --- "This site": presence (docs/spec/SITE_PRESENCE.md): Let it ask / Hide window.ml ---

const LV = { use: "unknown", agents: "off", selfApprove: false };
const HIDDEN_NOTE = "Its calls are refused, and it sees nothing of window.ml. Let it ask · Deny";
const visibleButton = (p, id) => p.doc.getElementById(id)?.textContent ?? null;
const visibleEdits = (p) => p.sent.filter((m) => m.type === "SITE_ACCESS" && m.payload?.edit).map((m) => m.payload.edit);

test("popup: Let it ask is offered for an unknown origin that sees nothing, and only then", async () => {
    const hidden = await loadPopup({ site: { decision: "unknown", levels: LV, presence: "hidden" } });
    assert.equal(visibleButton(hidden, "siteLetAsk"), "Let it ask");
    assert.equal(await at.tipOf(hidden, at.byId(hidden, "siteLetAsk")), "The site sees that window.ml is here, and may ask you for access after you click on it.");
    assert.equal(visibleButton(hidden, "siteHide"), null);
    for (const [decision, levels, presence] of [["always", { ...LV, use: "always" }, "full"], ["session", { ...LV, use: "session" }, "full"], ["denied", { ...LV, use: "denied" }, "hidden"]]) {
        const p = await loadPopup({ site: { decision, levels, presence } });
        assert.equal(visibleButton(p, "siteLetAsk"), null, decision);
        assert.equal(visibleButton(p, "siteHide"), null, decision);
    }
    await at.click(hidden, at.byId(hidden, "siteLetAsk"), 5);
    assert.deepEqual(visibleEdits(hidden), [{ op: "visible", origin: "https://site.example", on: true }]);
});

test("popup: a marked origin reads Can ask and offers Hide it, which sends on:false", async () => {
    const lists = { always: [], session: [], denied: [], agents: {}, selfApprove: [], visible: ["https://site.example"] };
    const p = await loadPopup({ site: { decision: "unknown", levels: LV, presence: "ask", lists } });
    assert.equal(p.doc.getElementById("siteOrigin").textContent, "https://site.example");
    assert.deepEqual([at.siteShows(p).pill, at.siteShows(p).note], ["Can ask", "It can see window.ml and ask you for access. Hide it · Deny"]);
    assert.equal(visibleButton(p, "siteLetAsk"), null);
    assert.equal(visibleButton(p, "siteHide"), "Hide it");
    assert.equal(await at.tipOf(p, at.byId(p, "siteHide")), "The site sees nothing of window.ml again.");
    assert.doesNotMatch(p.doc.getElementById("siteAccess").textContent, /—/);
    await at.click(p, at.byId(p, "siteHide"), 5);
    assert.deepEqual(visibleEdits(p), [{ op: "visible", origin: "https://site.example", on: false }]);
});

test("popup: an ask that comes from Let sites ask for access (not marked) reads Can ask and offers no Hide it", async () => {
    const p = await loadPopup({ site: { decision: "unknown", levels: LV, presence: "ask" } });
    assert.deepEqual([at.siteShows(p).pill, at.siteShows(p).note], ["Can ask", "It can see window.ml and ask you for access. Deny"]);
    assert.notEqual(at.siteShows(p).note, HIDDEN_NOTE);
    assert.equal(visibleButton(p, "siteHide"), null);
    assert.equal(visibleButton(p, "siteLetAsk"), null, "it already asks");
});

// --- a site's reason: control, direction and invisible characters are shown, each marker an element of its own ---

/** The markers of `el`, as text. */
const ctlMarks = (el) => [...el.querySelectorAll(".ctl-mark")].map((m) => m.textContent);
/** A reason with an override, a zero-width space, a lone surrogate and a tag character (above U+FFFF, so two units long), and beside them the marker typed as plain words. */
const HIDDEN_REASON = "a\u202eb\u200bc\ud800d\u{E0068}e \u27e8U+202E\u27e9";
const HIDDEN_SHOWN = "The site says: \u201ca\u27e8U+202E\u27e9b\u27e8U+200B\u27e9c\u27e8U+D800\u27e9d\u27e8U+E0068\u27e9e \u27e8U+202E\u27e9\u201d";
const HIDDEN_MARKS = ["\u27e8U+202E\u27e9", "\u27e8U+200B\u27e9", "\u27e8U+D800\u27e9", "\u27e8U+E0068\u27e9"];

test("popup: a request row marks the hidden characters of the site's reason, and a marker the site typed is not one", async () => {
    const p = await loadPopup({ accessRequests: () => ({ requests: [req({ origin: "https://asker.example", kind: "access", reason: HIDDEN_REASON })] }) });
    const says = p.doc.querySelector("#waitingList .site-says");
    assert.equal(says.textContent, HIDDEN_SHOWN);
    assert.deepEqual(ctlMarks(says), HIDDEN_MARKS);
});

test("popup: the self-approval confirmation marks the site's reason, and the next one opened shows only its own", async () => {
    const asks = [req({ origin: "https://a.example", kind: "selfApprove", allowed: true, reason: HIDDEN_REASON }), req({ origin: "https://b.example", kind: "selfApprove", allowed: true, reason: "plain" })];
    const p = await loadPopup({ accessRequests: () => ({ requests: asks }) });
    const review = [...p.doc.querySelectorAll("#waitingList .req-buttons button")].filter((b) => b.textContent === "Review\u2026");
    const says = () => p.doc.getElementById("selfApproveSays");
    await at.click(p, review[0]);
    assert.equal(says().textContent, HIDDEN_SHOWN);
    assert.deepEqual(ctlMarks(says()), HIDDEN_MARKS);
    await at.click(p, review[1]);
    assert.equal(says().textContent, "The site says: \u201cplain\u201d");
    assert.deepEqual(ctlMarks(says()), []);
});

// --- the header's way to the browser's page for this extension ---

test("popup: the puzzle-piece button opens this extension's page in the browser, in a tab, and closes the popup", async () => {
    const p = await loadPopup();
    const opened = [];
    p.win.chrome.tabs.create = async (o) => { opened.push(o); return {}; };
    const btn = p.doc.getElementById("openExtensions");
    assert.ok(btn.querySelector("svg"), "an icon, like the chat and gear buttons beside it");
    assert.ok(btn.getAttribute("aria-label"), "an icon-only control is named");
    btn.click();
    await p.flush();
    assert.deepEqual(opened, [{ url: "chrome://extensions/?id=test" }], "the details page for this extension id, in the browser's scheme");
    assert.equal(p.closed.value, true);
});

// --- the API key's eye (SecretInput's) ---

test("popup: the API key is hidden, its eye shows it and hides it again, and a key saved elsewhere is hidden again", async () => {
    const p = await loadPopup();
    const key = p.doc.getElementById("apiKey");
    const eye = p.doc.querySelector(".secret-eye");
    assert.equal(key.type, "password");
    assert.equal(eye.getAttribute("aria-pressed"), "false");
    await at.click(p, eye);
    assert.equal(key.type, "text");
    assert.equal(eye.getAttribute("aria-pressed"), "true");
    assert.equal(eye.getAttribute("aria-label"), "Hide what is typed");
    await at.click(p, eye);
    assert.equal(key.type, "password");
    await at.click(p, eye);
    p.changed({ apiKey: { newValue: "sk-saved-elsewhere" } });
    await p.flush(8);
    assert.equal(key.value, "sk-saved-elsewhere");
    assert.equal(key.type, "password", "a key that changed from outside is hidden again");
    assert.equal(eye.getAttribute("aria-pressed"), "false");
});
