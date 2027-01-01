// sidebar-asks.test.js — a step's nested asks on the surfaces (src/sidebar/transcript/ask-card.tsx): the card shows the
// call's resolved facts and never the script, its answer names the ask, answered calls gather in one footer under the
// step (a row each, opening to everything), and the HUD card answers one from the keyboard. The worker's half is tests/nested-asks.test.mjs.

const { test, after } = require("node:test");
const assert = require("node:assert");
const { sameNodeLoose } = require("./same-node.mjs");
const { closeSidebarWorlds, loadSidebarWorld } = require("./helpers");
const { agentStart, agentStep, untilUnheld, actInCard, fire } = require("./sidebar-helpers");

after(closeSidebarWorlds);

const ID = "a0123456789abcdef01234567";
const SCRIPT = "const r = await ml.sh.run(['git', 'status']); return r.code // SCRIPT-TEXT";
const FACTS = {
    argv: ["git", "--no-pager", "status"], program: { path: "/usr/bin/git", inRoot: false }, cwd: { path: "/w/proj", inRoot: true },
    env: { set: [], free: true }, secrets: [], paths: [], repo: { root: "/w/proj", reasons: [] }, repoConfigRunsCode: false,
    effects: "unknown", described: false, why: ["the program's version was not reported"], runner: false, mode: "host", sandboxed: false, placement: "host-plain",
};
const ask = (over = {}) => ({ id: ID, kind: "sh", facts: FACTS, state: "pending", raisedAt: 1000, ...over });
/** A running exec step (its own gate already approved) carrying asks. */
const running = (hash, asks) => agentStep(hash, 1, { seq: 1, pending: true, awaitingApproval: false, approval: "user", tool: "exec", arguments: { js: SCRIPT }, asks });

// --- the card in the transcript ---

/** Open the session's transcript from the sessions list. */
async function open(w) {
    w.shadow.querySelector(".row").click();
    await w.tick();
}

/** Open the exec step itself: the footer of answered calls is part of its body, so it is there once the step is open. */
async function openStep(w) {
    const head = [...w.shadow.querySelectorAll(".astep.tool .astep-head")].find((h) => /exec/.test(h.textContent));
    head.click();
    await w.tick();
}

test("a waiting ask is a card under its step that shows the call's facts, never the script, and flags what to look at twice", async () => {
    const w = await loadSidebarWorld();
    await w.dispatch(agentStart("ask1", "check the repo"));
    await w.dispatch(running("ask1", [ask()]));
    await open(w);
    const card = w.shadow.querySelector(".astep-approve.ask");
    assert.ok(card, "the ask's card rendered");
    const text = card.textContent;
    assert.match(text, /wants to start a program/);
    assert.match(text, /git --no-pager status/);
    assert.match(text, /\/w\/proj/);
    assert.doesNotMatch(text, /SCRIPT-TEXT|ml\.sh\.run/, "the card shows what will run, not the script that computed it");
    const warned = [...card.querySelectorAll(".ask-facts .warn dt")].map((d) => d.textContent);
    assert.ok(warned.includes("Sandbox"), "an unsandboxed call is flagged");
    assert.ok(warned.includes("Does"), "unknown effects are flagged");
    sameNodeLoose(card.querySelector(".appr-btn.remember"), null, "an ask has no Keep: widening is a policy, never a button");
    // The code the command came from stays open above the card, in the panel as in the reading view: the card names one call,
    // and the script is the context for which. (It used to stay shut, the step saying "needs approval" in its row.)
    const step = w.shadow.querySelector(".astep.tool");
    assert.ok(step.classList.contains("open"), "the step is open while one of its commands waits");
    assert.match(step.querySelector(".astep-body")?.textContent || "", /SCRIPT-TEXT/, "and its code is there to read");
});

test("Approve on an ask posts its id beside the step's seq, and the card goes at once", async () => {
    const w = await loadSidebarWorld();
    await w.dispatch(agentStart("ask2", "check the repo"));
    await w.dispatch(running("ask2", [ask()]));
    await open(w);
    const posted = [];
    w.window.postMessage = (d) => posted.push(d);
    await untilUnheld(w.shadow);
    w.shadow.querySelector(".astep-approve.ask .appr-btn.yes").click();
    await w.tick();
    const msg = posted.find((m) => m.__mlSidebarApp === "approval");
    assert.deepEqual([msg.hash, msg.seq, msg.decision, msg.ask, msg.persist], ["ask2", 1, true, ID, false]);
    // Decided here, so it is not a card to answer again while the worker answers. In the calm view it eases away for a beat
    // (`leaving`), without its buttons and out of the accessibility tree; anywhere else it is simply gone.
    assert.equal(w.shadow.querySelectorAll(".astep-approve.ask:not(.leaving)").length, 0, "decided here, so not drawn again while the worker answers");
    sameNodeLoose(w.shadow.querySelector(".astep-approve.ask.leaving .appr-btn"), null, "a card on its way out has nothing left to press");
});

// --- a program that reveals other processes: the card's third answer (PROGRAM_MANIFEST.md, ruling 31) ---

const REVEALS_WHY = { line: "Asking because ps shows other processes.", detail: "d", cause: "reveals", program: "ps" };
const PS_FACTS = { ...FACTS, argv: ["ps", "-ef"], effects: [], described: true, why: [], reveals: { what: "processes", program: "ps", allowed: false } };

test("a call that asks only because its program reveals other processes offers Always allow, which lists the program before it approves", async () => {
    const w = await loadSidebarWorld({ sync: { shellRevealsAllow: ["lsof"] } });
    await w.dispatch(agentStart("rev1", "list processes"));
    await w.dispatch(running("rev1", [ask({ facts: PS_FACTS, why: REVEALS_WHY })]));
    await open(w);
    const card = w.shadow.querySelector(".astep-approve.ask");
    assert.match(card.textContent, /ps shows other processes: their arguments, users and open files/, "the card says what the program shows");
    const always = card.querySelector(".appr-btn.appr-always");
    assert.ok(always, "the third answer is drawn");
    assert.equal(always.textContent, "Always allow ps");
    const posted = [];
    w.window.postMessage = (d) => posted.push(d);
    await untilUnheld(w.shadow);
    always.click();
    await w.tick();
    await w.tick();
    assert.deepEqual(w.syncStore.shellRevealsAllow, ["lsof", "ps"], "the program is added to the list, the others kept");
    const msg = posted.find((m) => m.__mlSidebarApp === "approval");
    assert.deepEqual([msg.hash, msg.seq, msg.decision, msg.ask, msg.persist], ["rev1", 1, true, ID, false], "and the call is approved");
});

test("no Always allow on a call that asks for any other reason, or with no reveals cause", async () => {
    const w = await loadSidebarWorld();
    await w.dispatch(agentStart("rev2", "list processes"));
    await w.dispatch(running("rev2", [ask({ facts: { ...PS_FACTS, effects: "unknown" } })]));
    await open(w);
    sameNodeLoose(w.shadow.querySelector(".appr-always"), null, "without the reveals cause, two answers");
    assert.equal(w.syncStore.shellRevealsAllow, undefined, "and nothing is written");
});

test("answered calls gather in ONE footer in the step's body: a row each, with how it ended and the person's note, and no buttons", async () => {
    const w = await loadSidebarWorld();
    await w.dispatch(agentStart("ask3", "check the repo"));
    await w.dispatch(running("ask3", [ask({ state: "allowed", answeredAt: 4000 }), ask({ id: "a1123456789abcdef01234567", state: "denied", answeredAt: 9000, note: "not that branch", facts: { ...FACTS, argv: ["git", "checkout", "main"] } })]));
    await open(w);
    sameNodeLoose(w.shadow.querySelector(".shcalls"), null, "a collapsed step carries no footer: it folds with the step");
    await openStep(w);
    sameNodeLoose(w.shadow.querySelector(".astep-approve.ask"), null);
    assert.equal(w.shadow.querySelectorAll(".shcalls").length, 1, "one footer for the step, not a block per call");
    assert.match(w.shadow.querySelector(".shcalls .disc-head").textContent, /ml\.sh\s*2 calls.*2 asked.*1 denied/);
    const rows = [...w.shadow.querySelectorAll(".shc-entry")];
    assert.equal(rows.length, 2);
    assert.match(rows[0].querySelector(".shc-row").textContent, /git.*allowed after 3 s/);
    assert.match(rows[1].querySelector(".shc-row").textContent, /git.*denied after 8 s/);
    assert.match(rows[1].textContent, /not that branch/, "the person's note is in the row's body");
    assert.ok(rows[1].querySelector(".shc-row .dot.err.hollow"), "a denied call is a ring: it never ran, which is not the same as failing");
    assert.match(rows[1].querySelector(".shc-row .dot-tip-line").textContent, /Denied: the call never ran.*threw Denied/);
    sameNodeLoose(rows[0].querySelector(".shc-row .dot.hollow"), null, "a call that ran is a disc");
    sameNodeLoose(w.shadow.querySelector(".shcalls .appr-btn"), null, "an answered call has no buttons");
});

test("an allowed ask that ran says what the host applied and what protected names changed during it, flagged on the row too", async () => {
    const w = await loadSidebarWorld();
    await w.dispatch(agentStart("ask7", "install"));
    const outcome = { ran: "host-sandbox", envelope: { write: "today", exec: "any" }, asked: { write: "roots", exec: "program-only" },
        protectedChanged: [{ root: "/w/proj", name: ".git/hooks/pre-commit", change: "created" }] };
    await w.dispatch(running("ask7", [
        ask({ state: "allowed", answeredAt: 2000, outcome }),
        ask({ id: "a1123456789abcdef01234567", state: "denied", answeredAt: 3000, outcome }),
        ask({ id: "a2123456789abcdef01234567", state: "allowed", answeredAt: 3000, outcome: { protectedChanged: "not a list" } }),
    ]));
    await open(w);
    await openStep(w);
    const [ran, denied, odd] = [...w.shadow.querySelectorAll(".shc-entry")];
    const warned = [...ran.querySelectorAll(".shc-facts .warn dt")].map((d) => d.textContent);
    assert.ok(warned.includes("Sandbox applied") && warned.includes("Protected names"), "less than was asked for, and a hook appeared: both flagged");
    assert.ok(ran.classList.contains("warn"), "and the ROW says so, not only what is inside it");
    assert.match(ran.querySelector(".shc-row .dot-tip-line")?.textContent || "", /^Worth a look: Sandbox applied: .*Protected names: /, "the dot names what raised it, and only what happened after the answer: the card's own warnings were on the card the person approved");
    assert.match(w.shadow.querySelector(".shcalls .disc-head").textContent, /worth a look/, "and so does the footer");
    assert.match(ran.textContent, /changed during this call in \/w\/proj: \.git\/hooks\/pre-commit created/);
    assert.match(ran.textContent, /not the write roots, exec program-only that was asked for/);
    const deniedLabels = [...denied.querySelectorAll(".shc-facts dt")].map((d) => d.textContent);
    assert.ok(!deniedLabels.includes("Sandbox applied") && !deniedLabels.includes("Protected names"), "a denied call never ran: no outcome is drawn");
    assert.ok(odd, "an outcome of another shape does not break the row");
});

test("a call that ran without asking is a row under the step: the command, who allowed it, and the card's outcome lines", async () => {
    const w = await loadSidebarWorld();
    await w.dispatch(agentStart("unask1", "tidy"));
    const outcome = { ran: "host-sandbox", envelope: { write: "today", exec: "any" }, asked: { write: "roots", exec: "program-only" }, protectedChanged: [] };
    await w.dispatch(agentStep("unask1", 1, { seq: 1, approval: "user", tool: "exec", arguments: { js: SCRIPT }, result: "0", shCalls: [
        { program: "ls", durationMs: 3 },
        { program: "find", durationMs: 7, unasked: { by: "policy", policy: "tidy build", argv: ["find", "build", "-name", "*.o", "-delete"], outcome } },
    ] }));
    await open(w);
    await openStep(w);
    const rows = [...w.shadow.querySelectorAll(".shc-entry")];
    assert.equal(rows.length, 1, "a span with no unasked record draws nothing");
    assert.match(rows[0].querySelector(".shc-row").textContent, /find.*ran without asking \(the policy "tidy build"\)/);
    assert.match(rows[0].querySelector(".copyable-code").textContent, /find build -name .*\*\.o.* -delete/);
    assert.match(rows[0].textContent, /Allowed by\s*the policy "tidy build"/);
    const warned = [...rows[0].querySelectorAll(".shc-facts .warn dt")].map((d) => d.textContent);
    assert.deepEqual(warned, ["Sandbox applied"], "less than was asked for is flagged here as on the card");
    assert.doesNotMatch(rows[0].textContent, /SCRIPT-TEXT/, "the facts, never the script");
});

test("a call a policy refused is a denied row under the step: the policy's label is text, and the dot does not say a person refused it", async () => {
    const w = await loadSidebarWorld();
    await w.dispatch(agentStart("refu1", "tidy"));
    const label = 'No <b class="evil">rm</b> **ever**';
    await w.dispatch(agentStep("refu1", 1, { seq: 1, approval: "user", tool: "exec", arguments: { js: SCRIPT }, result: "0",
        asks: [{ id: "a1", kind: "sh", state: "allowed", raisedAt: 0, answeredAt: 2000, facts: { argv: ["git", "push"] } }],
        shRefused: [{ call: "ml.sh", argv: ["rm", "-rf", "build"], policy: label, id: "p1", scope: "global", at: 1000 }, { call: "ml.sh", argv: ["git", "push"], policy: "No pushes", at: 2001, ask: "a1" }], shRefusedMore: 12 }));
    await open(w);
    await openStep(w);
    const rows = [...w.shadow.querySelectorAll(".shc-entry")];
    assert.equal(rows.length, 2);
    assert.ok(rows[0].querySelector(".shc-row").textContent.includes(`refused by the policy "${label}"`), rows[0].textContent);
    assert.equal(w.shadow.querySelectorAll(".evil").length, 0, "the label makes no markup");
    assert.match(rows[1].querySelector(".shc-row").textContent, /git.*allowed, then refused by the policy "No pushes"/);
    for (const r of rows) assert.ok(r.querySelector(".shc-row").classList.contains("denied"));
    // The second was stored without the policy's id: its name reads the same, as text.
    assert.equal(rows[1].querySelector(".shc-said").children.length, 0);
    for (const r of rows) assert.equal(r.querySelector(".shc-row .tt-pop").textContent, "Refused by a policy: the call never ran. In the script, ml.sh.run threw Denied.");
    assert.match(w.shadow.querySelector(".shcalls").textContent, /14 calls.*14 denied/);
    assert.match(w.shadow.querySelector(".shcalls").textContent, /and 12 more refused by a policy/);
});

test("a bash -c call shows its script as lines, the way it was written, not run together on one", async () => {
    const w = await loadSidebarWorld();
    await w.dispatch(agentStart("script1", "demo"));
    const body = "cat > demo.sh <<'EOF'\necho hi\nEOF\nchmod +x demo.sh";
    await w.dispatch(running("script1", [ask({ state: "allowed", answeredAt: 2000, facts: { ...FACTS, argv: ["bash", "-c", body] } })]));
    await open(w);
    await openStep(w);
    const code = w.shadow.querySelector(".shc-entry .copyable-code");
    assert.equal(code.textContent.replace(/\u00a0/g, " ").split("\n").filter(Boolean).length >= 4, true, "one line per line of the script");
    assert.match(w.shadow.querySelector(".shc-entry .shc-via").textContent, /bash -c/);
});

test("an ask only the external channel answers is drawn without buttons", async () => {
    const w = await loadSidebarWorld();
    await w.dispatch(agentStart("ask4", "check the repo"));
    await w.dispatch(running("ask4", [ask({ external: true })]));
    await open(w);
    const card = w.shadow.querySelector(".astep-approve.ask");
    assert.ok(card);
    sameNodeLoose(card.querySelector(".appr-btn"), null);
    assert.match(card.textContent, /external approver/);
});

test("the step's later events keep its asks: its DONE does not wipe what it asked", async () => {
    const w = await loadSidebarWorld();
    await w.dispatch(agentStart("ask5", "check the repo"));
    await w.dispatch(running("ask5", [ask({ state: "allowed", answeredAt: 2000 })]));
    await w.dispatch(agentStep("ask5", 1, { seq: 1, tool: "exec", arguments: { js: SCRIPT }, result: "0", approval: "user" }));
    await open(w);
    await openStep(w);
    assert.equal(w.shadow.querySelectorAll(".shc-entry").length, 1);
});

test("an ask of a kind this build does not know is drawn as its facts, and still answerable", async () => {
    const w = await loadSidebarWorld();
    await w.dispatch(agentStart("ask6", "check the repo"));
    await w.dispatch(running("ask6", [ask({ kind: "teleport", facts: { where: "the moon" } })]));
    await open(w);
    const card = w.shadow.querySelector(".astep-approve.ask");
    assert.match(card.textContent, /asks for teleport/);
    assert.match(card.textContent, /where.*the moon/);
    assert.ok(card.querySelector(".appr-btn.yes"));
});

// --- the HUD card ---

test("HUD card: a waiting ask takes the card, Enter allows it by its id, and Esc on the next denies", async () => {
    const w = await loadSidebarWorld();
    await w.raw({ __mlSidebarSurface: "card" });
    await w.dispatch(agentStart("askH", "check the repo"));
    await w.dispatch(running("askH", [ask()]));
    await w.flush();
    assert.ok(w.shadow.querySelector(".card-body .astep-approve.ask"), "the ask's card is the HUD's body");
    assert.match(w.shadow.querySelector(".card-head")?.textContent || "", /Approval needed/);
    sameNodeLoose(w.shadow.querySelector(".card-foot-appr"), null, "the step gate's footer is not drawn for an ask");
    const posted = [];
    w.window.postMessage = (d) => posted.push(d);
    await actInCard(w.window);
    fire(w.window.document.body, new w.window.KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    const msg = posted.find((m) => m.__mlSidebarApp === "approval");
    assert.deepEqual([msg.decision, msg.ask, msg.seq], [true, ID, 1]);
});

// --- red team: an ask's answer never lands on the step's own gate ---

test("red team: an ask drawn with a missing or empty id never posts an answer that names no ask (the step's own gate)", async () => {
    // A forged event (a page writing under the "none" claim, shell.ts workerClaim) or any producer bug can draw an ask
    // without a usable id. Its Approve must not post `{hash, seq}` alone: the worker reads that as the step's own gate.
    for (const [i, over] of [[1, { id: "" }], [2, { id: undefined }]]) {
        const w = await loadSidebarWorld();
        const hash = `askR${i}`;
        await w.dispatch(agentStart(hash, "check the repo"));
        await w.dispatch(running(hash, [ask(over)]));
        await open(w);
        const posted = [];
        w.window.postMessage = (d) => posted.push(d);
        await untilUnheld(w.shadow);
        const yes = w.shadow.querySelector(".astep-approve.ask .appr-btn.yes");
        if (yes) { yes.click(); await w.tick(); }
        for (const m of posted.filter((m) => m.__mlSidebarApp === "approval"))
            assert.ok(typeof m.ask === "string" && m.ask, `id ${JSON.stringify(over.id)}: the answer named no ask, so it would resolve ${m.hash}:${m.seq}`);
    }
    // positive control: a well-formed ask posts its id (the test above, "Approve on an ask posts its id")
});

test("the raw-argv toggle sits in the command block's toolbar beside copy, and swaps the block to the argv", async () => {
    const w = await loadSidebarWorld();
    await w.dispatch(agentStart("raw1", "tidy"));
    await w.dispatch(agentStep("raw1", 1, { seq: 1, approval: "user", tool: "exec", arguments: { js: SCRIPT }, result: "0", shCalls: [
        { program: "find", durationMs: 7, unasked: { by: "policy", policy: "tidy build", argv: ["find", "build", "-name", "a b"], outcome: { ran: "host-sandbox", protectedChanged: [] } } },
    ] }));
    await open(w);
    // The footer is in the step's body (open it if it is folded): which of the two a build has is not this test's concern.
    if (!w.shadow.querySelector(".shcalls")) { [...w.shadow.querySelectorAll(".astep.tool .astep-head")].find((h) => /exec/.test(h.textContent)).click(); await w.tick(); }
    const block = () => w.shadow.querySelector(".shc-entry .copyable-code");
    const toggle = () => block().querySelector(".code-tools .code-tool");
    assert.equal(toggle().textContent, "raw argv", "the toggle is in the toolbar, not under the facts");
    toggle().click();
    await w.tick();
    assert.match(block().textContent, /\["find","build","-name","a b"\]/, "the block now shows the argv as the model sent it");
    assert.equal(toggle().textContent, "command");
});

// --- `by`: a call a policy allowed while it waited ---

test("by: a call a policy allowed while it waited names the policy on its row, as text; a malformed by reads as before", async () => {
    const w = await loadSidebarWorld();
    await w.dispatch(agentStart("askby", "check the repo"));
    const label = "<img src=x id=by-img> **git** is fine";
    await w.dispatch(running("askby", [
        ask({ state: "allowed", answeredAt: 4000, by: { policy: label } }),
        ask({ id: "a1123456789abcdef01234567", state: "allowed", answeredAt: 4000, by: { policy: 7 } }),
    ]));
    await open(w);
    await openStep(w);
    const [named, odd] = [...w.shadow.querySelectorAll(".shc-entry .shc-row")];
    assert.ok(named.textContent.includes(`allowed by the policy "${label}" after 3 s`), named.textContent);
    sameNodeLoose(w.shadow.querySelector("#by-img"), null, "the label is text, never markup");
    assert.match(odd.textContent, /git.*allowed after 3 s/);
    assert.doesNotMatch(odd.textContent, /policy/);
});

test("by: an answered non-call ask a policy allowed names it on its line under the step, as text, never markup", async () => {
    const w = await loadSidebarWorld();
    await w.dispatch(agentStart("askbyf", "read the page"));
    const label = "<img id=x> p";
    await w.dispatch(running("askbyf", [ask({ kind: "fetch", facts: { url: "https://site.example/a" }, state: "allowed", answeredAt: 4000, by: { policy: label } })]));
    await open(w);
    const done = w.shadow.querySelector(".astep-ask-done");
    assert.ok(done, "positive control: the answered ask draws its line");
    assert.ok(done.textContent.includes(`allowed by the policy "${label}"`), done.textContent);
    sameNodeLoose(w.shadow.querySelector("#x"), null, "the label is text, never markup");
});

test("by: a denied ask that carries a `by` keeps the denied word on its line and names no policy", async () => {
    const w = await loadSidebarWorld();
    await w.dispatch(agentStart("askbyd", "read the page"));
    await w.dispatch(running("askbyd", [ask({ kind: "fetch", facts: { url: "https://site.example/a" }, state: "denied", answeredAt: 4000, by: { policy: "no fetches" } })]));
    await open(w);
    const done = w.shadow.querySelector(".astep-ask-done");
    assert.ok(done, "positive control: the answered ask draws its line");
    assert.match(done.textContent, /: denied after 3 s/);
    assert.doesNotMatch(done.textContent, /policy|no fetches/);
});

// --- the answered line names what the card named ---

test("an answered ask's line names what its card named, for every kind that draws one", async () => {
    const card = { type: "action", verb: "Send", input: "q=cats", target: "to search on Search" };
    const cases = [
        ["fetch", { url: "https://site.example/a?q=1" }, "Asked to fetch https://site.example/a?q=1: allowed after 3 s"],
        ["sheet", { sheet: "https://docs.google.com/spreadsheets/d/abc/edit", id: "abc" }, "Asked to read the Google Sheet https://docs.google.com/spreadsheets/d/abc/edit: allowed after 3 s"],
        ["server", { bundle: "search", fn: "find", args: { q: "cats" }, card }, "Asked to make the server call Send q=cats to search on Search: allowed after 3 s"],
        ["page", { origin: "https://shop.example", tool: "add_to_cart", args: { sku: "K9" } }, "Asked to run the page's tool add_to_cart from https://shop.example: allowed after 3 s"],
        ["files-edit", { op: "remove", path: "attached/f1/notes.txt", size: 12 }, "Asked to delete notes.txt: allowed after 3 s"],
        // Facts without the field, and a kind this build does not know: the kind alone, as before.
        ["fetch", {}, "Asked to run fetch: allowed after 3 s"],
        ["sheet", { sheet: 7 }, "Asked to run sheet: allowed after 3 s"],
        ["later", { url: "https://site.example/a" }, "Asked to run later: allowed after 3 s"],
    ];
    const w = await loadSidebarWorld();
    await w.dispatch(agentStart("asksaid", "read the page"));
    await w.dispatch(running("asksaid", cases.map(([kind, facts], i) => ask({ id: `a${i}123456789abcdef01234567`, kind, facts, state: "allowed", answeredAt: 4000 }))));
    await open(w);
    await openStep(w);
    assert.deepEqual([...w.shadow.querySelectorAll(".astep-ask-done")].map((e) => e.textContent.trim()), cases.map((c) => c[2]));
});

test("an answered ask's address is drawn as text, with its line breaks and direction marks shown", async () => {
    const w = await loadSidebarWorld();
    await w.dispatch(agentStart("askctl", "read the page"));
    await w.dispatch(running("askctl", [ask({ kind: "page", facts: { origin: "https://shop.example", tool: "<img id=tool-img>\u202epay\nnow" }, state: "allowed", answeredAt: 4000 })]));
    await open(w);
    await openStep(w);
    const line = w.shadow.querySelector(".astep-ask-done");
    assert.ok(line, "positive control: the line is drawn");
    sameNodeLoose(w.shadow.querySelector("#tool-img"), null, "the name is text, never markup");
    assert.equal(line.querySelectorAll(".ctl-mark").length, 2, line.textContent);
    assert.doesNotMatch(line.textContent, /[\u202e\n]/);
});
