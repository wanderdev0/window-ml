// popup-controls.test.mjs — what the toolbar popup's controls do that a row per setting does not reach: the segmented
// choices' arrow keys, the self-approval confirmation's focus and Escape, what a redraw keeps, the VRAM bar and one
// model's unload, the typed model and the tooltips. The popup is loaded as in popup.test.mjs.

import { readFileSync } from "node:fs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { byId as el, chosen, click, loadedModel, loadedModel2, loadPopup, pickModel, presets, radio, siteShows, statusLine as status, tipOf, type } from "./helpers-popup-fixture.mjs";
import { sameNode } from "./same-node.mjs";

const ORIGIN = "https://site.example";
/** A SITE_ACCESS answer whose decision is `before`, then `after()` once that returns one. */
const siteAnswers = (before, after) => (pl) => ({ data: { lists: { always: [], session: [], denied: [], agents: {}, selfApprove: [] }, origin: pl.origin, decision: after(pl) ?? before } });
/** The SITE_ACCESS payloads that carry an edit. */
const siteEdits = (p) => p.payloads("SITE_ACCESS").filter((pl) => pl.edit);
/** The VRAM block's use line and the names of the resident models. */
const vram = (p) => [p.doc.querySelector(".vr-use").textContent, ...[...p.doc.querySelectorAll(".vr-name")].map((n) => n.textContent)].join("\n");
/** A grant's switch. */
const grantSwitch = (p, name) => p.doc.querySelector(`input[data-grant="${name}"]`);
/** Wait long enough for the popup's fixed-delay work (the 500 ms VRAM poll runs at 5 ms with `fastTimers`). */
const settle = (p) => p.flush(12);

// --- segmented choices: the arrow keys ---

/** Press a key on the focused element. */
const press = async (p, key) => { p.doc.activeElement.dispatchEvent(new p.win.KeyboardEvent("keydown", { key, bubbles: true, cancelable: true })); await p.flush(2); };

test("popup: a segmented choice is a radio group the arrows move along, focus with them, stopping at its ends", async () => {
    const p = await loadPopup({ preset: presets.connected() });
    radio(p, "theme", "auto").focus();
    assert.deepEqual(["auto", "dark", "light"].map((v) => radio(p, "theme", v).tabIndex), [0, -1, -1], "Tab reaches the chosen one only");
    for (const [key, now] of [["ArrowRight", "dark"], ["ArrowDown", "light"], ["ArrowRight", "light"], ["ArrowLeft", "dark"], ["Home", "auto"], ["ArrowUp", "auto"], ["End", "light"]]) {
        await press(p, key);
        assert.equal(chosen(p, "theme"), now, key);
        assert.equal(p.doc.activeElement.dataset.v, now, `${key}: focus`);
    }
    assert.equal(p.syncStore.theme, "light");
});

test("popup: the arrows work the four corners too", async () => {
    const p = await loadPopup({ preset: presets.connected() });
    radio(p, "cardCorner", "bottom-right").focus();
    await press(p, "ArrowLeft");
    assert.equal(p.syncStore.cardCorner, "bottom-left");
});

// --- segmented choices that grant: a key that moves never chooses ---

/** The popup over a site whose access and agent level follow the edits sent. */
const grantingSite = async (access, agents) => {
    const now = { use: access, agents };
    const answer = (pl) => {
        if (pl.edit?.op === "allow") now.use = pl.edit.scope;
        if (pl.edit?.op === "revoke") now.use = "unknown";
        if (pl.edit?.op === "agents") now.agents = pl.edit.level;
        return { data: { lists: { always: [], session: [], denied: [], agents: {}, selfApprove: [] }, origin: pl.origin, decision: now.use, levels: { ...now, selfApprove: false } } };
    };
    return loadPopup({ preset: presets.connected(), answers: { SITE_ACCESS: answer } });
};
/** The options of a choice Tab can reach. */
const tabStops = (p, name, values) => values.filter((v) => radio(p, name, v).tabIndex === 0);

for (const [name, values, start, last, wanted] of [
    ["access", ["unknown", "session", "always"], "unknown", "always", { Enter: { op: "allow", origin: ORIGIN, scope: "session" }, " ": { op: "allow", origin: ORIGIN, scope: "always" } }],
    ["agents", ["off", "ask", "always"], "off", "always", { Enter: { op: "agents", origin: ORIGIN, level: "ask" }, " ": { op: "agents", origin: ORIGIN, level: "always" } }],
]) {
    const open = () => grantingSite(name === "access" ? start : "always", name === "agents" ? start : "off");

    test(`popup: on ${name}, the arrows, Home and End move focus and grant nothing`, async () => {
        const p = await open();
        radio(p, name, start).focus();
        for (const [key, focused] of [["ArrowRight", values[1]], ["ArrowDown", last], ["ArrowRight", last], ["ArrowLeft", values[1]], ["Home", start], ["ArrowUp", start], ["End", last]]) {
            await press(p, key);
            assert.equal(p.doc.activeElement.dataset.v, focused, `${key}: focus`);
            assert.deepEqual(tabStops(p, name, values), [focused], `${key}: the tab stop follows the focus`);
        }
        assert.deepEqual(siteEdits(p), []);
        assert.equal(chosen(p, name), start);
        el(p, "openChat").focus();
        await p.flush(2);
        assert.deepEqual(tabStops(p, name, values), [start], "focus left: the chosen option is the tab stop again");
    });

    for (const [key, at, says] of [["Enter", values[1], "Enter"], [" ", last, "Space"]]) {
        test(`popup: on ${name}, ${says} on the focused option sends exactly one edit`, async () => {
            const p = await open();
            radio(p, name, start).focus();
            await press(p, at === last ? "End" : "ArrowRight");
            await press(p, key);
            assert.deepEqual(siteEdits(p).map((e) => e.edit), [wanted[key]]);
            assert.equal(chosen(p, name), at);
        });
    }
}

/** Every key a segmented choice that grants acts on: what each does, from "off"/the middle option. */
const SEG_KEYS = { ArrowRight: "moves", ArrowDown: "moves", ArrowLeft: "moves", ArrowUp: "moves", Home: "moves", End: "moves", Enter: "chooses", " ": "chooses" };
/** Keys a control could come to handle: every printable ASCII one and the named ones a keyboard has. */
const ANY_KEY = [...Array.from({ length: 95 }, (_, i) => String.fromCharCode(32 + i)), ..."Enter Tab Escape Backspace Delete Insert Home End PageUp PageDown ArrowUp ArrowDown ArrowLeft ArrowRight Shift Control Alt Meta AltGraph CapsLock NumLock ScrollLock ContextMenu Pause PrintScreen Clear Select Accept Again Cancel Execute Find Help Props Undo Redo Copy Cut Paste Process Unidentified Dead Compose Convert NonConvert GoBack GoForward BrowserBack BrowserForward MediaPlayPause F1 F2 F3 F4 F5 F6 F7 F8 F9 F10 F11 F12".split(" ")];

test("popup: on Access and Agents, the keys of SEG_KEYS are the only ones the choice acts on, each as listed", async () => {
    assert.ok(Object.keys(SEG_KEYS).every((k) => ANY_KEY.includes(k)));
    for (const [name, values] of [["access", ["unknown", "session", "always"]], ["agents", ["off", "ask", "always"]]]) {
        const p = await grantingSite(name === "access" ? "session" : "always", name === "agents" ? "ask" : "off");
        const middle = radio(p, name, values[1]);
        for (const key of ANY_KEY) {
            middle.focus();
            // Focus another option, so a key that chooses has something to change.
            const from = SEG_KEYS[key] === "chooses" ? radio(p, name, values[2]) : middle;
            from.focus();
            const sent = siteEdits(p).length;
            const e = new p.win.KeyboardEvent("keydown", { key, bubbles: true, cancelable: true });
            from.dispatchEvent(e);
            await p.flush(2);
            const did = siteEdits(p).length > sent ? "chooses" : p.doc.activeElement !== from ? "moves" : e.defaultPrevented ? "swallows" : undefined;
            assert.equal(did, SEG_KEYS[key], `${name}: ${JSON.stringify(key)}`);
            if (did === "chooses") await click(p, radio(p, name, values[1]), 3);
        }
    }
});

test("popup: agents from Off to Always is one click that sends exactly one edit", async () => {
    const p = await grantingSite("always", "off");
    await click(p, radio(p, "agents", "always"), 5);
    assert.deepEqual(siteEdits(p).map((e) => e.edit), [{ op: "agents", origin: ORIGIN, level: "always" }]);
});

// --- "This site": which sentence each state draws ---

/** Each sentence of the card, as [its words, the links in it]. */
const SENTENCES = {
    hidden: ["Its calls are refused, and it sees nothing of window.ml. Let it ask · Deny", ["Let it ask", "Deny"]],
    mayAsk: ["It can see window.ml and ask you for access. Deny", ["Deny"]],
    marked: ["It can see window.ml and ask you for access. Hide it · Deny", ["Hide it", "Deny"]],
    session: ["Until the browser restarts.", []],
    denied: ["Refused, and it can't ask again. Stop denying", ["Stop denying"]],
    agentsAsk: ["Each start asks you first.", []],
    agentsAlways: ["Starts agents without asking.", []],
    agentsDenied: ["Denied: it can't ask. Stop denying", ["Stop denying"]],
    selfApprove: ["Approves its own actions. Set in DevTools Settings → Permissions.", []],
};

test("popup: each Access and Agents state draws its own sentence, with its links, and none of the others", async () => {
    const origin = ORIGIN;
    const site = (decision, { agents = "off", selfApprove = false, presence, marked = false } = {}) => ({ decision, ...(presence ? { presence } : {}), levels: { use: decision, agents, selfApprove }, lists: { always: [], session: [], denied: [], agents: {}, selfApprove: [], visible: marked ? [origin] : [] } });
    for (const [label, state, access, agents] of [
        ["off and hidden", site("unknown"), "hidden", null],
        ["off and may ask", site("unknown", { presence: "ask" }), "mayAsk", null],
        ["off, marked by the person", site("unknown", { presence: "ask", marked: true }), "marked", null],
        ["session", site("session"), "session", ""],
        ["always", site("always"), null, ""],
        ["denied", site("denied"), "denied", null],
        ["agents ask", site("always", { agents: "ask" }), null, "agentsAsk"],
        ["agents always", site("always", { agents: "always" }), null, "agentsAlways"],
        ["agents denied", site("always", { agents: "denied" }), null, "agentsDenied"],
        ["self-approval on", site("always", { agents: "always", selfApprove: true }), null, "selfApprove"],
    ]) {
        const p = await loadPopup({ preset: presets.connected(), site: state });
        const card = el(p, "siteAccess");
        const lines = { access: card.querySelector(":scope > .st-line"), agents: card.querySelector("#siteAgents .st-line") };
        const drawn = (line) => line?.querySelector('[data-note], .st-fixed') ?? null;
        for (const [name, want] of [["access", access], ["agents", agents]]) {
            const at = drawn(lines[name]);
            const [words, links] = SENTENCES[want] ?? ["", []];
            assert.equal(at?.textContent ?? "", words, `${label}: ${name}`);
            assert.deepEqual([...(at?.querySelectorAll("button") ?? [])].map((b) => b.textContent), links, `${label}: ${name} links`);
        }
        const all = card.textContent;
        for (const [key, [words]] of Object.entries(SENTENCES)) if (key !== access && key !== agents) assert.equal(all.includes(words), false, `${label}: says ${key}`);
        assert.equal(!!el(p, "siteHide"), access === "marked", `${label}: Hide it`);
    }
});

// --- the fetch hosts: a local address is named as it is typed ---

/** The words for a typed host that is this machine or a local network. */
const localWords = (host) => `This reaches your machine or local network: ${host} is not a public address.`;
/** The warning under the Add field, or null. */
const typedWarning = (p) => p.doc.querySelector("[data-local-preview]");

test("popup: a local host is warned of while it is typed, before any click, and in Add's answer; a public one is not", async () => {
    for (const [typed, host] of [["localhost", "localhost"], ["127.0.0.1", "127.0.0.1"], ["printer.local", "printer.local"], ["192.168.1.20", "192.168.1.20"], ["  HTTP://Localhost:8080/x ", "localhost"]]) {
        const p = await loadPopup({ preset: presets.connected(), grant: true });
        type(p, el(p, "hostDomain"), typed);
        await p.flush(1);
        assert.equal(typedWarning(p)?.querySelector(".warn-title").textContent, "Warning: a local address", typed);
        assert.equal(typedWarning(p).textContent.includes(localWords(host)), true, typed);
        assert.ok(el(p, "hostDomain").closest(".fh-add").nextElementSibling === typedWarning(p), "under the field");
        assert.deepEqual(p.calls.permRequested, [], "nothing asked for yet");
        el(p, "hostAdd").click();
        assert.equal(p.calls.permRequested.length, 1, "asked within the click itself: nothing is awaited first");
        await p.flush(5);
        assert.equal(status(p)[0], localWords(host), typed);
        sameNode(typedWarning(p), null, "the field is empty again");
    }
    const p = await loadPopup({ preset: presets.connected(), grant: true });
    for (const typed of ["example.com", "raw.githubusercontent.com", "8.8.8.8", "localhost.example.com"]) {
        type(p, el(p, "hostDomain"), typed);
        await p.flush(1);
        sameNode(typedWarning(p), null, typed);
    }
    type(p, el(p, "hostDomain"), "localhost");
    await p.flush(1);
    assert.ok(typedWarning(p));
    type(p, el(p, "hostDomain"), "");
    await p.flush(1);
    sameNode(typedWarning(p), null, "cleared");
});

test("popup: a hostile typed value makes no element and puts none of its characters on the page", async () => {
    const p = await loadPopup({ preset: presets.connected(), grant: true });
    const images = () => p.doc.querySelectorAll("img").length;
    const before = images();
    for (const typed of ["<img src=x onerror=alert(1)>", "localhost/<img src=x onerror=alert(1)>", "local\u202ehost", "local\u200bhost", "\u2066localhost\u2069", "http://localhost/\u202e<img src=x>", "http://local\u200bhost/"]) {
        type(p, el(p, "hostDomain"), typed);
        await p.flush(1);
        assert.equal(images(), before, JSON.stringify(typed));
        const said = typedWarning(p)?.textContent ?? "";
        assert.equal(/[<>\p{Cf}]/u.test(said), false, JSON.stringify(typed));
        if (said) assert.ok(said.includes(localWords("localhost")), JSON.stringify(typed));
    }
});

// --- the self-approval confirmation ---

/** A site asking to approve its own actions. */
const SELF = { origin: ORIGIN, domain: "site.example", kind: "selfApprove", agents: false, at: Date.now(), state: "pending", asks: 1, allowed: true, reason: "my own tool" };

test("popup: the confirmation opens with Deny focused and Allow disabled, and Escape after a click on its text closes it with nothing sent", async () => {
    const p = await loadPopup({ accessRequests: () => ({ requests: [SELF] }) });
    await click(p, p.doc.querySelector(".req-buttons button"));
    const dialog = el(p, "selfApproveDialog");
    assert.equal(dialog.hidden, false);
    sameNode(p.doc.activeElement, el(p, "selfApproveDeny"));
    assert.equal(el(p, "selfApproveAllow").disabled, true);
    await new Promise((r) => setTimeout(r, 700));
    await p.flush(1);
    assert.equal(el(p, "selfApproveAllow").disabled, true, "still held most of a second later");
    // A click on the text moves focus to the box, which has to be focusable for Escape to reach the popup at all.
    const box = dialog.querySelector(".md-box");
    assert.equal(box.getAttribute("tabindex"), "-1");
    box.focus();
    const escape = new p.win.KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
    box.dispatchEvent(escape);
    await p.flush(2);
    assert.equal(escape.defaultPrevented, true, "the browser does not close the popup on it");
    assert.equal(dialog.hidden, true);
    assert.equal(p.sent.some((m) => m.type === "ACCESS_REQUESTS" && m.payload?.decision), false, "neither a grant nor a denial");
    assert.equal(p.sent.some((m) => m.type === "SITE_ACCESS" && m.payload?.edit), false);
    assert.equal(p.doc.querySelectorAll(".req-row").length, 1, "still waiting");
    sameNode(p.doc.activeElement, p.doc.querySelector(".req-buttons button"), "focus returns to Review…");
});

// --- waiting: an answer, and what a redraw keeps ---

test("popup: Free all redraws the VRAM block only: a ticked Let it start agents too stays ticked", async () => {
    const request = { origin: "https://asker.example", domain: "asker.example", kind: "access", agents: true, at: Date.now(), state: "pending", asks: 1, allowed: false };
    const p = await loadPopup({ preset: presets.connected(), fastTimers: true, accessRequests: () => ({ requests: [request] }) });
    const box = () => p.doc.querySelector(".req-check input");
    await click(p, box());
    el(p, "unload").click();
    await settle(p);
    assert.equal(vram(p), "Nothing loaded");
    assert.equal(box().checked, true);
});

test("popup: an answered request leaves the list before the worker replies", async () => {
    const request = { origin: "https://asker.example", domain: "asker.example", kind: "access", agents: false, at: Date.now(), state: "pending", asks: 1, allowed: false };
    const p = await loadPopup({ answers: { ACCESS_REQUESTS: (pl) => (pl.decision ? { data: { requests: [] }, delay: 500 } : { data: { requests: [request] } }) } });
    await click(p, p.doc.querySelector(".req-buttons button"), 1);
    sameNode(p.doc.querySelector(".req-row"), null);
    assert.equal(el(p, "waiting").hidden, true);
});

test("popup: denying an allowed site takes Off, then Deny, and each edit reads the waiting requests again", async () => {
    let decision = "always";
    const p = await loadPopup({ answers: { SITE_ACCESS: siteAnswers("always", (pl) => { if (pl.edit) decision = pl.edit.op === "deny" ? "denied" : "unknown"; return decision; }) } });
    sameNode(el(p, "siteDeny"), null, "an allowed site has no Deny of its own");
    const reads = () => p.payloads("ACCESS_REQUESTS").length;
    const before = reads();
    await click(p, radio(p, "access", "unknown"), 5);
    await click(p, el(p, "siteDeny"), 5);
    assert.deepEqual(siteEdits(p).map((e) => e.edit.op), ["revoke", "deny"]);
    assert.equal(siteShows(p).pill, "Denied");
    assert.equal(reads(), before + 2);
});

// --- waiting: an answer the worker refuses ---

/** Two sites asking, and a popup whose answer fails as `failure` says, the list read after it as `reread` says. */
const failedAnswer = async (failure, reread) => {
    const ask = (origin) => ({ origin, domain: origin.slice(8), kind: "access", agents: false, at: Date.now(), state: "pending", asks: 1, allowed: false });
    const two = [ask("https://a.example"), ask("https://b.example")];
    let failed = false;
    const p = await loadPopup({ answers: { ACCESS_REQUESTS: (pl) => {
        if (pl.decision) { failed = true; return failure; }
        return failed ? reread(two) : { data: { requests: two } };
    } } });
    await click(p, p.doc.querySelector(".req-buttons button"), 5);
    return { p, listed: [...p.doc.querySelectorAll(".req-row code")].map((c) => c.textContent) };
};

test("popup: an answer the worker refuses leaves the request listed, as the list is read again", async () => {
    for (const failure of [{ error: "nope" }, { lastError: "the worker went away" }]) {
        const { listed } = await failedAnswer(failure, (two) => ({ data: { requests: [...two, { ...two[0], origin: "https://c.example" }] } }));
        assert.deepEqual(listed, ["https://a.example", "https://b.example", "https://c.example"], JSON.stringify(failure));
    }
});

test("popup: an answer that fails, with the list unreadable after it, puts the list back as it was", async () => {
    for (const failure of [{ error: "nope" }, { lastError: "the worker went away" }]) {
        const { p, listed } = await failedAnswer(failure, () => failure);
        assert.deepEqual(listed, ["https://a.example", "https://b.example"], JSON.stringify(failure));
        assert.equal(el(p, "waiting").hidden, false);
    }
});

test("popup: two answers on their way, one failing with its re-read and one accepted: only the failed one is put back, in its place, and the rest stay", async () => {
    const ask = (name) => ({ origin: `https://${name}.example`, domain: `${name}.example`, kind: "access", agents: false, at: Date.now(), state: "pending", asks: 1, allowed: false });
    const names = ["a", "b", "c", "d"];
    let broken = false;
    const p = await loadPopup({ answers: { ACCESS_REQUESTS: (pl) => {
        // The first site's answer fails late, and so does the read after it; the last one's is accepted at once, with a list of new objects.
        if (pl.decision && pl.origin === "https://a.example") { broken = true; return { error: "nope", delay: 60 }; }
        if (pl.decision) return { data: { requests: ["b", "c"].map(ask) } };
        return broken ? { error: "nope" } : { data: { requests: names.map(ask) } };
    } } });
    const listed = () => [...p.doc.querySelectorAll(".req-row code")].map((c) => c.textContent[8]).join("");
    const rowOf = (name) => [...p.doc.querySelectorAll(".req-row")].find((x) => x.querySelector("code").textContent.includes(`//${name}.`));
    // Answered from the bottom row up, so neither of the two pressed has just moved.
    rowOf("d").querySelector(".req-buttons button").click();
    rowOf("a").querySelector(".req-buttons button").click();
    await p.flush(2);
    assert.equal(listed(), "bc", "both answered ones are gone while the first one's answer is on its way");
    await p.flush(10);
    assert.equal(listed(), "abc");
});

test("popup: a failed answer puts back only its own request, once", async () => {
    // guards: src/popup/waiting.tsx, putBack
    const ask = (name) => ({ origin: `https://${name}.example`, domain: `${name}.example`, kind: "access", agents: false, at: Date.now(), state: "pending", asks: 1, allowed: false });
    let broken = false;
    const p = await loadPopup({ fastTimers: true, answers: { ACCESS_REQUESTS: (pl) => {
        // a's answer fails late, and so does the read after it; d's is accepted at once, with a still waiting.
        if (pl.decision && pl.origin === "https://a.example") { broken = true; return { error: "nope", delay: 300 }; }
        if (pl.decision) return { data: { requests: ["a", "b", "c"].map(ask) } };
        return broken ? { error: "nope" } : { data: { requests: ["a", "b", "c", "d"].map(ask) } };
    } } });
    const listed = () => [...p.doc.querySelectorAll(".req-row code")].map((c) => c.textContent[8]).join("");
    const press = (name) => [...p.doc.querySelectorAll(".req-row")].find((x) => x.querySelector("code").textContent.includes(`//${name}.`)).querySelector(".req-buttons button").click();
    press("a");
    await p.flush(10);
    assert.equal(listed(), "bcd");
    press("d");
    await p.flush(40);
    assert.equal(p.payloads("ACCESS_REQUESTS").filter((pl) => pl.decision).length, 2);
    assert.equal(listed(), "abc");
});

// --- waiting: a row that has just moved does not answer for a second ---

/** Sites a and b asking, and what the worker was told of each. */
async function twoAsking() {
    const ask = (name) => ({ origin: `https://${name}.example`, domain: `${name}.example`, kind: "access", agents: true, at: Date.now(), state: "pending", asks: 1, allowed: false });
    let list = ["a", "b"].map(ask);
    const told = [];
    const p = await loadPopup({ fastTimers: true, answers: { ACCESS_REQUESTS: (pl) => {
        if (pl.decision) { told.push([pl.origin, pl.decision.answer]); list = list.filter((x) => x.origin !== pl.origin); }
        return { data: { requests: list } };
    } } });
    /** The button of that name in the row at the top of the list: the same point each time. */
    const top = (words) => [...p.doc.querySelector(".req-row").querySelectorAll("button")].find((b) => b.textContent === words);
    const drawn = async () => { for (let i = 0; i < 20; i++) await null; };
    return { p, told, top, drawn, listed: () => [...p.doc.querySelectorAll(".req-row code")].map((c) => c.textContent) };
}

test("popup: a request's row that took an answered one's place does not answer for a second", async () => {
    // guards: src/popup/waiting.tsx, RequestItem's `held`
    for (const second of ["Always allow", "Allow until browser restarts", "Deny"]) {
        const { p, told, top, drawn, listed } = await twoAsking();
        top("Always allow").click();
        await drawn();
        assert.deepEqual(listed(), ["https://b.example"], "the next row is at the top now");
        top(second).click();
        p.doc.querySelector(".req-check input").click();
        await drawn();
        assert.deepEqual({ told, listed: listed(), agents: p.doc.querySelector(".req-check input").checked }, { told: [["https://a.example", "always"]], listed: ["https://b.example"], agents: false }, second);
    }
});

test("popup: after that second the row answers its own press", async () => {
    // guards: src/popup/waiting.tsx, RequestItem's timer
    const { p, told, top, listed } = await twoAsking();
    assert.equal(top("Always allow").disabled, false, "a row that has not moved answers at once");
    top("Always allow").click();
    await p.flush(8);
    assert.ok(p.timers.includes(1000), "held for one second");
    top("Deny").click();
    await p.flush(5);
    assert.deepEqual({ told, listed: listed() }, { told: [["https://a.example", "always"], ["https://b.example", "deny"]], listed: [] });
});

/** One site asking (or `names`) on a connected popup with a model loaded; `answerIt` answers the top one and lets the popup draw. */
async function lastAsking(names = ["a"]) {
    const ask = (name) => ({ origin: `https://${name}.example`, domain: `${name}.example`, kind: "access", agents: false, at: Date.now(), state: "pending", asks: 1, allowed: false });
    let list = names.map(ask);
    const p = await loadPopup({ fastTimers: true, preset: presets.connected(), answers: { ACCESS_REQUESTS: (pl) => { if (pl.decision) list = list.filter((x) => x.origin !== pl.origin); return { data: { requests: list } }; } } });
    const drawn = async () => { for (let i = 0; i < 20; i++) await null; };
    const answerIt = async () => { p.doc.querySelector(".req-buttons button").click(); await drawn(); assert.equal(el(p, "waiting").hidden, true, "the card is gone"); };
    /** What the popup asked the worker to do, reads left out. */
    const did = () => p.sent.map((m) => (m.type === "SITE_ACCESS" && !m.payload?.edit ? null : m.type)).filter((t) => ["CANCEL_ALL_RUNS", "OLLAMA_UNLOAD", "SITE_ACCESS"].includes(t));
    const controls = { stop: () => el(p, "stopAllRuns"), free: () => el(p, "unload"), unload: () => p.doc.querySelector(".vr-x"), access: () => radio(p, "access", "always") };
    return { p, drawn, answerIt, did, controls };
}

test("popup: when the last request is answered, the cards that move up into its place do nothing for a second", async () => {
    // guards: src/popup/waiting.tsx, holdBelow
    for (const name of ["stop", "free", "unload", "access"]) {
        const { p, drawn, answerIt, did, controls } = await lastAsking();
        const was = chosen(p, "access"), before = did().length;
        await answerIt();
        const at = controls[name]();
        at.focus();
        at.click();
        for (const key of ["Enter", " "]) at.dispatchEvent(new p.win.KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
        await drawn();
        assert.deepEqual({ did: did().slice(before), access: chosen(p, "access") }, { did: [], access: was }, name);
        sameNode(p.doc.activeElement, at, "and the focus stays where it was");
    }
});

test("popup: after that second those cards answer", async () => {
    // guards: src/popup/waiting.tsx, setRequests' timer
    for (const [name, type] of [["stop", "CANCEL_ALL_RUNS"], ["free", "OLLAMA_UNLOAD"], ["unload", "OLLAMA_UNLOAD"], ["access", "SITE_ACCESS"]]) {
        const { p, answerIt, did, controls } = await lastAsking();
        const before = did().length;
        await answerIt();
        await p.flush(8);
        controls[name]().click();
        await p.flush(5);
        assert.ok(did().slice(before).includes(type), name);
    }
});

/** From here on the popup's one-second timers run on a clock that the returned function moves. */
function holdClock(p) {
    const { setTimeout: set, clearTimeout: clear } = p.win;
    const due = new Map();
    let now = 0, n = 0;
    p.win.setTimeout = (fn, ms, ...a) => { if (ms !== 1000) return set(fn, ms, ...a); due.set(`clock${++n}`, [now + ms, fn]); return `clock${n}`; };
    p.win.clearTimeout = (id) => { if (!due.delete(id)) clear(id); };
    return async (ms) => {
        now += ms;
        for (const [id, [at, fn]] of [...due]) if (at <= now && due.delete(id)) fn();
        await p.flush(2);
    };
}

/** A connected popup that lists the requests `first`, then `then` once the site's Access is edited, on a held clock. */
async function relisted(first, then) {
    const ask = ([name, over]) => ({ origin: `https://${name}.example`, domain: `${name}.example`, kind: "access", agents: false, at: Date.now(), state: "pending", asks: 1, allowed: false, ...over });
    let reads = 0;
    const p = await loadPopup({ fastTimers: true, preset: presets.connected(), accessRequests: (pl) => ({ requests: (pl?.decision || reads++ === 0 ? first : then).map(ask) }) });
    const advance = holdClock(p);
    await click(p, radio(p, "access", "session"), 8);
    /** The buttons of one site's row. */
    const buttons = (name) => [...[...p.doc.querySelectorAll(".req-row")].find((x) => x.querySelector("code").textContent.includes(`//${name}.`)).querySelectorAll("button")];
    const decisions = () => p.payloads("ACCESS_REQUESTS").filter((pl) => pl.decision).length;
    return { p, advance, buttons, decisions };
}

test("popup: a request drawn where another row was, or moved to a place no row had, does not answer for a second", async () => {
    // guards: src/popup/waiting.tsx, useMoves
    for (const [first, then, name] of [[[["a"]], [["b"]], "b"], [[["k"]], [["n"], ["k"]], "k"]]) {
        const { p, buttons, decisions } = await relisted(first, then);
        assert.deepEqual(buttons(name).map((b) => b.disabled), [true, true, true], name);
        buttons(name)[1].click();
        await p.flush(2);
        assert.equal(decisions(), 0, name);
    }
});

test("popup: a moved row's Review… and Let it start agents do not answer for a second", async () => {
    // guards: src/popup/waiting.tsx, RequestItem
    for (const [over, words] of [[{ kind: "selfApprove", allowed: true }, "Review…"], [{ allowed: true, agents: true }, "Let it start agents"]]) {
        const { p, advance, buttons, decisions } = await relisted([["a"], ["x", over]], [["x", over]]);
        const button = () => buttons("x").find((b) => b.textContent === words);
        const acted = () => !el(p, "selfApproveDialog").hidden || decisions() > 0;
        assert.equal(button().disabled, true, words);
        button().click();
        await p.flush(2);
        assert.equal(acted(), false, words);
        await advance(1000);
        button().click();
        await p.flush(2);
        assert.equal(acted(), true, words);
    }
});

test("popup: the cards below the requests are held for a second from their latest change", async () => {
    // guards: src/popup/waiting.tsx, setRequests
    const { p, did, controls } = await lastAsking(["a", "b"]);
    const advance = holdClock(p);
    const answer = async (row) => { p.doc.querySelectorAll(".req-row")[row].querySelector(".req-buttons button").click(); await p.flush(3); };
    const stop = async () => { controls.stop().click(); await p.flush(3); return did().includes("CANCEL_ALL_RUNS"); };
    await answer(1);
    await advance(600);
    await answer(0);
    assert.equal(el(p, "waiting").hidden, true);
    await advance(600);
    assert.equal(await stop(), false, "0.6 s after the latest change");
    await advance(400);
    assert.equal(await stop(), true);
});

test("popup: Enter and Space on a held card have their default prevented", async () => {
    // guards: src/popup/waiting.tsx, swallow
    for (const name of ["stop", "free", "unload", "access"]) {
        const { p, answerIt, controls } = await lastAsking();
        const advance = holdClock(p);
        const prevented = (key) => !controls[name]().dispatchEvent(new p.win.KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
        await answerIt();
        assert.deepEqual(["Enter", " "].map(prevented), [true, true], name);
        if (name === "access") continue;
        await advance(1000);
        assert.deepEqual(["Enter", " "].map(prevented), [false, false], name);
    }
});

// --- waiting: the list after a site edit ---

test("popup: a list that cannot be read after a site edit keeps the last one", async () => {
    const ask = { origin: "https://a.example", domain: "a.example", kind: "access", agents: false, at: Date.now(), state: "pending", asks: 1, allowed: false };
    for (const failure of [{ error: "nope" }, { lastError: "the worker went away" }]) {
        let reads = 0;
        const p = await loadPopup({ accessRequests: () => (reads++ ? failure : { data: { requests: [ask] } }) });
        await click(p, radio(p, "access", "session"), 5);
        assert.equal(reads, 2, "the edit reads the list again");
        assert.deepEqual([...p.doc.querySelectorAll(".req-row code")].map((c) => c.textContent), ["https://a.example"], JSON.stringify(failure));
    }
});

test("popup: a site edit that changes the requests holds the cards below for a second", async () => {
    // guards: src/popup/waiting.tsx, reloadRequests
    const { p, advance } = await relisted([["a"]], []);
    const stop = async () => { el(p, "stopAllRuns").click(); await p.flush(3); return p.payloads("CANCEL_ALL_RUNS").length; };
    assert.equal(el(p, "waiting").hidden, true);
    assert.equal(await stop(), 0);
    await advance(1000);
    assert.equal(await stop(), 1);
});

// --- VRAM: the capacity bar, the spill, one model's unload ---

test("popup: with the box's capacity the use is named against it and a bar is split by model; with none there is no bar", async () => {
    const GIB = 1024 ** 3;
    const info = { compute: { system_compute: { total_memory: 64 * GIB }, supported_gpus: [{ gpu_id: "0", name: "A", runner: "cuda", total_memory: 24 * GIB, free_memory: GIB }, { gpu_id: "1", name: "B", runner: "cuda", total_memory: 24 * GIB, free_memory: GIB }] } };
    const p = await loadPopup({ preset: presets.connected({ loaded: [loadedModel(), loadedModel2()] }), answers: { OLLAMA_INFO: () => ({ data: info }) } });
    assert.equal(p.doc.querySelector(".vr-use").textContent, "14.50 GiB of 48.00 GiB");
    assert.deepEqual([...p.doc.querySelectorAll(".vr-bar span")].map((s) => Math.round(parseFloat(s.style.width))), [23, 7]);
    // Absent is not zero: an answer with nothing in it, and a read that failed, name no capacity and draw no bar.
    const none = [{ data: null }, {}, { data: {} }, { error: "HTTP 500" }, { lastError: "no answer" }, { data: { compute: { supported_gpus: [] } } }, { data: { compute: { supported_gpus: [{ gpu_id: "0", name: "A", runner: "cuda", total_memory: 0, free_memory: 0 }] } } }];
    for (const answer of none) {
        const q = await loadPopup({ preset: presets.connected(), answers: { OLLAMA_INFO: () => answer } });
        assert.equal(q.doc.querySelector(".vr-use").textContent, "11.00 GiB in use", JSON.stringify(answer));
        sameNode(q.doc.querySelector(".vr-bar"), null);
    }
});

test("popup: a model partly in system RAM says how much of it, and its Unload unloads that model alone", async () => {
    const offloaded = loadedModel({ sizeGB: 16, sizeBytes: 16 * 1024 ** 3 });
    let gone = false;
    const p = await loadPopup({ preset: presets.connected(), answers: {
        OLLAMA_PS: () => ({ data: gone ? [loadedModel2()] : [offloaded, loadedModel2()] }),
        OLLAMA_UNLOAD: () => { gone = true; return { data: ["qwen3:14b"] }; },
    } });
    const chip = p.doc.querySelector(".vr-chip.warn");
    assert.equal(chip.textContent, "31% CPU");
    assert.equal(await tipOf(p, chip), "5.00 GiB of it is in system RAM, so it runs slower");
    await click(p, p.doc.querySelector('[aria-label="Unload qwen3:14b"]'), 5);
    assert.deepEqual(p.payloads("OLLAMA_UNLOAD"), [{ model: "qwen3:14b" }]);
    assert.deepEqual(status(p), ["Unloaded: qwen3:14b", "ok"]);
    assert.equal(p.payloads("OLLAMA_PS").length, 2, "gone at the first read, so no polling for the other model");
});

// --- the model field and the tooltips ---

test("popup: the model picker offers the server's models and a typed one, and no row that names none", async () => {
    const p = await loadPopup({ preset: presets.connected() });
    p.doc.querySelector("#model .tp-pill").click();
    await p.flush(3);
    const rows = [...p.doc.querySelectorAll('.tp-pop [role="option"] .tp-title')].map((x) => x.textContent);
    assert.ok(rows.length > 0 && rows.every((x) => !/default/i.test(x)), rows.join(", "));
    assert.equal(p.doc.querySelector("#model .tp-pill").classList.contains("tp-pill-quiet"), false, "a pill in its settings row, not the start page's quiet button");
    const none = await loadPopup({ sync: { chatUrl: "http://host/api/chat/completions" }, answers: { LIST_MODELS: () => ({ data: [] }) } });
    assert.equal(none.doc.querySelector("#model .tp-pill-text").textContent, "Choose a model");
});

test("popup: a model the server does not list is taken as typed", async () => {
    const p = await loadPopup({ preset: presets.connected() });
    await pickModel(p, "gpt-5.1-preview");
    await click(p, el(p, "save"), 5);
    assert.equal(p.syncStore.model, "gpt-5.1-preview");
});

test("popup: every control that had a tooltip still has one, in the panel's", async () => {
    const request = { origin: "https://asker.example", domain: "asker.example", kind: "access", agents: false, at: Date.now(), state: "pending", asks: 1, allowed: false };
    const p = await loadPopup({ preset: presets.connected(), accessRequests: () => ({ requests: [request] }) });
    const button = (words) => [...p.doc.querySelectorAll(".req-buttons button")].find((b) => b.textContent === words);
    for (const [find, tip] of [
        [el(p, "openExtensions"), "This extension's page in the browser: pin it, turn it off, allow it in incognito"],
        [el(p, "openChat"), "All sessions and chats: read them, answer them, start new ones"],
        [el(p, "openConfig"), "Settings: connection, permissions, appearance"],
        [p.doc.querySelector(".secret-eye"), "Show or hide what is typed"],
        [el(p, "test"), "Saves, then sends a test prompt"],
        [el(p, "save"), "Save without testing"],
        [grantSwitch(p, "sheets").parentElement, "Grant host access to Google Sheets (docs.google.com)"],
        [grantSwitch(p, "incognito").parentElement, "Open the browser's extension settings to allow Incognito"],
        [el(p, "stopAllRuns"), "Abort all in-flight agent runs and clear their saved state"],
        [el(p, "unload"), "Evict all loaded models from VRAM"],
        [el(p, "refreshVram"), "Refresh VRAM usage"],
        [radio(p, "access", "session"), "Allow until browser restarts"],
        [el(p, "siteDeny"), "Refuse it, and stop it asking"],
        [button("Allow until browser restarts"), "Allowed until the browser restarts"],
        [button("Deny"), "Refuse it, and stop it asking. Undo in DevTools Settings → Permissions."],
    ]) assert.equal(await tipOf(p, find), tip);
    sameNode(p.doc.querySelector("[title]"), null, "no browser tooltips");
});

// --- the bundle ---

test("popup: its bundle carries no maths renderer, highlighter or beautifier", () => {
    const bundle = readFileSync(new URL("../dist/popup.js", import.meta.url), "utf8");
    assert.ok(bundle.length < 250_000, `dist/popup.js is ${bundle.length} characters`);
    assert.equal(bundle.includes("KaTeX parse error"), false);
});
