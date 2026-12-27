// sidebar-answer-covers.test.js — in the sidebar's app: an approval card's answers ignore a press for a moment after anything that covered them is gone.
//
// guards: src/sidebar/transcript/answer-hold.ts useAnswerHold
const { test, after } = require("node:test");
const assert = require("node:assert");
const { closeSidebarWorlds, loadSidebarWorld } = require("./helpers");
const { agentStart, agentStep } = require("./sidebar-helpers");

after(closeSidebarWorlds);

const settle = async (w) => { await w.tick(); await w.tick(); };
async function until(w, pred, what) {
    const end = Date.now() + 5000;
    for (;;) {
        await settle(w);
        if (pred()) return;
        if (Date.now() > end) assert.fail(`timed out waiting for ${what}`);
        await new Promise((r) => setTimeout(r, 10));
    }
}
const approve = (w) => w.shadow.querySelector(".astep-approve:not(.ask) .appr-btn.yes");
const live = (w) => approve(w) && approve(w).getAttribute("aria-disabled") === null;
/** A pointer press: down, then the click it makes. */
const press = async (w, el) => { for (const t of ["pointerdown", "click"]) el.dispatchEvent(new w.window.MouseEvent(t, { bubbles: true, cancelable: true, detail: 1 })); await settle(w); };
/** A press on Approve with nothing awaited between: what the second press of a double click is. */
const again = (w) => { for (const t of ["pointerdown", "click"]) approve(w).dispatchEvent(new w.window.MouseEvent(t, { bubbles: true, cancelable: true, detail: 2 })); };

/** A step's approval card whose answers are open, in a page that is laid out: answers have a place, and a window covers all of it. */
async function openCard(hash) {
    const w = await loadSidebarWorld(), posts = [];
    const box = (l, t, wd, h) => ({ left: l, top: t, right: l + wd, bottom: t + h, width: wd, height: h, x: l, y: t });
    w.window.Element.prototype.getBoundingClientRect = function () { return this.matches(".chat-dialog-back") ? box(0, 0, 800, 900) : this.matches(".appr-btn") ? box(300, 500, 80, 24) : box(0, 0, 0, 0); };
    w.window.postMessage = (d) => { if (d.__mlSidebarApp === "approval") posts.push(d); };
    await w.dispatch(agentStart(hash, "do the thing"));
    await w.dispatch(agentStep(hash, 1, { seq: 1, pending: true, awaitingApproval: true, tool: "click", arguments: { selector: "#go" } }));
    w.shadow.querySelector(".row").click();
    await until(w, () => live(w), "the answers to open");
    return { w, posts };
}
/** After its cover is gone the card is held, answers nothing, and then answers once. */
async function heldThenOpen(w, posts, how) {
    again(w);
    assert.equal(posts.length, 0, `${how}: the press right after`);
    await until(w, () => approve(w).getAttribute("aria-disabled") === "true", `${how}: the hold to start`);
    await press(w, approve(w));
    assert.equal(posts.length, 0, `${how}: a press inside the hold`);
    await until(w, () => live(w), `${how}: the hold to end`);
    await press(w, approve(w));
    assert.deepEqual(posts.map((p) => p.decision), [true], how);
}

test("ENUMERATED: a window over the card closed by its button, by Escape and by a press outside it: the answers are held, then open", async () => {
    const ways = {
        button: (w, back) => [...back.querySelectorAll("button")].at(-1).click(),
        Escape: (w) => w.window.document.dispatchEvent(new w.window.KeyboardEvent("keydown", { key: "Escape", bubbles: true })),
        outside: (w, back) => back.dispatchEvent(new w.window.MouseEvent("pointerdown", { bubbles: true })),
    };
    for (const [how, close] of Object.entries(ways)) {
        const { w, posts } = await openCard(`cov${how}`);
        w.shadow.querySelector(".appr-info").click();
        await settle(w);
        const back = w.shadow.querySelector(".chat-dialog-back");
        assert.ok(back, "control: the window is open");
        await new Promise((r) => setTimeout(r, 60));   // it is drawn for some frames
        again(w);
        assert.equal(posts.length, 0, `${how}: a press while covered`);
        close(w, back);
        await until(w, () => !w.shadow.querySelector(".chat-dialog-back"), "the window to go");
        await heldThenOpen(w, posts, how);
    }
});

test("ENUMERATED: what the page's shell draws over the card, its menu and its image viewer: held once the shell says it is closed", async () => {
    for (const said of ["__mlCornerMenuOpen", "__mlLightboxOpen"]) {
        const { w, posts } = await openCard(`cov${said.length}`);
        await w.raw({ [said]: true });
        await new Promise((r) => setTimeout(r, 60));
        again(w);
        assert.equal(posts.length, 0, `${said}: a press while it is open`);
        await w.raw({ [said]: false });
        await heldThenOpen(w, posts, said);
    }
});

test("Settings opened over the transcript and left again: the card is drawn anew and its answers are held", async () => {
    const { w, posts } = await openCard("covset");
    const before = approve(w);
    w.shadow.querySelector('[aria-label="Settings"]').click();
    await until(w, () => !approve(w), "Settings to take the transcript's place");
    w.shadow.querySelector('[aria-label="Back"]').click();
    await until(w, () => approve(w), "the card to come back");
    assert.ok(approve(w) !== before, "drawn anew");
    assert.equal(approve(w).getAttribute("aria-disabled"), "true");
    await heldThenOpen(w, posts, "settings");
});
