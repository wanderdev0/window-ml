// page-card-args.test.mjs — how the page tool's card draws the arguments: as a JSON code block, the text exactly as the page receives it, and nothing in it clickable (src/sidebar/transcript/page-ask-card.tsx).
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { sameNode } from "./same-node.mjs";
import { createRequire } from "node:module";
import "./stub-css.mjs";

const require = createRequire(import.meta.url);
const { closeSidebarWorlds, loadSidebarWorld } = require("./helpers");
const { agentStart, agentStep } = require("./sidebar-helpers");
after(closeSidebarWorlds);

const S = await import("../src/page-ask.ts");
const ORIGIN = "https://shop.example";

/** A sidebar world with one waiting page ask whose arguments are `args`, the panel opened on its run. */
async function cardWorld(args, hash) {
    const facts = { origin: ORIGIN, tool: "add_item", builtinName: false, args, secrets: [] };
    const w = await loadSidebarWorld();
    const ask = { id: "a0123456789abcdef01234567", kind: "page", facts, state: "pending", raisedAt: 1000 };
    await w.dispatch(agentStart(hash, "call the page's tool"));
    await w.dispatch(agentStep(hash, 1, { seq: 1, pending: true, awaitingApproval: false, approval: "user", tool: "add_item", arguments: {}, asks: [ask] }));
    w.shadow.querySelector(".row").click();
    await w.tick();
    return { w, facts, line: S.pageCardLines(facts).find((l) => l.key === "args") };
}

// --- the arguments draw as a JSON code block, as the page receives them ---

test("the arguments draw in the shared code block, and the block's text is exactly the args line's shown (and the details' block its full)", async () => {
    const fixtures = [
        { zebra: 1, apple: [3, 2, 1], mid: { b: 1, a: 2 } },
        { s: 'a"b\\n', t: "tab\there", u: "é ", n: 1.50e3, neg: -0.5, big: 1e21 },
    ];
    let i = 0;
    for (const args of fixtures) {
        const { w, line } = await cardWorld(args, `pca${i++}`);
        const root = w.shadow.querySelector(".page-ask-args");
        assert.ok(root, "the args row is drawn");
        const block = root.querySelector("pre.code code.hljs");
        assert.ok(block, "the args are in the shared code block (pre.code code.hljs)");
        // Shown exactly, but for a character that draws nothing or reorders: it is written as its JSON escape (visible-text.tsx).
        assert.equal(block.textContent, line.shown.replaceAll("\u2028", "\\u2028"), "the block's text is exactly shown");
        assert.deepEqual(JSON.parse(block.textContent), JSON.parse(line.shown), "and reads as the same arguments");
        assert.ok(block.querySelector("span[class^='hljs-']"), "valid JSON is highlighted as JSON");
        assert.equal(root.querySelectorAll("pre.code").length, 1, "no whole-view block when nothing was cut");
        assert.equal(line.fullLabel ?? null, null);
    }
});

test("the full view is a code block of exactly full, inside the details, when the arguments were cut", async () => {
    const { w, line } = await cardWorld({ keys: Array.from({ length: 900 }, (_, i) => ({ i, name: `item ${i}` })) }, "pca2");
    assert.ok(line.fullLabel, "the fixture is cut");
    const root = w.shadow.querySelector(".page-ask-args");
    const inside = root.querySelector("details pre.code code.hljs");
    assert.ok(inside, "the full view is in the code block");
    assert.equal(inside.textContent, line.full, "exactly full");
    assert.deepEqual(JSON.parse(inside.textContent), JSON.parse(line.full));
    assert.ok(inside.querySelector("span[class^='hljs-']"), "the full JSON parses, so it is highlighted");
    assert.equal(root.querySelector("details summary").textContent, line.fullLabel);
});

test("markup and a code fence in an argument draw as text inside the block: no element is built, and the label and details stay siblings of it", async () => {
    const note = "</code></pre><b>x</b> ``` <img src=x onerror=alert(1)>";
    const { w, line } = await cardWorld({ note }, "pca3");
    const card = w.shadow.querySelector(".page-ask");
    for (const el of card.querySelectorAll("b,img,script,iframe,a")) assert.fail(`built <${el.tagName.toLowerCase()}>`);
    for (const el of card.querySelectorAll("*")) for (const a of el.attributes) assert.ok(!/^on/i.test(a.name), `${el.tagName} has ${a.name}`);
    const root = card.querySelector(".page-ask-args");
    const block = root.querySelector("pre.code code.hljs");
    assert.ok(block.textContent.includes(JSON.stringify(note).slice(1, -1)), "the sequence is in the block as text");
    assert.equal(block.textContent, line.shown);
    assert.equal(root.querySelectorAll("pre").length, 1, "the fence did not close the block early");
    const kids = [...root.children];
    assert.equal(kids[0].className, "page-ask-label", "the label comes first");
    assert.ok(kids.slice(1).every((k) => !k.matches("b,img,code,pre") || k.querySelector("pre.code")), "nothing the page wrote sits beside the block");
    assert.equal(card.querySelectorAll(".page-ask-args").length, 1);
});

test("the cut view draws as plain text with its cut marker, and Show all arguments still holds the full JSON", async () => {
    const { w, line } = await cardWorld({ blob: "y".repeat(S.PAGE_ARGS_SHOWN + 500) }, "pca4");
    assert.ok(line.fullLabel && /more chars\)$/.test(line.shown));
    const root = w.shadow.querySelector(".page-ask-args");
    const shown = root.querySelector("pre.code code");
    assert.equal(shown.textContent, line.shown, "exactly shown, marker included");
    assert.ok(shown.textContent.includes("more chars)"));
    sameNode(shown.querySelector("span[class^='hljs-']"), null, "the cut text does not parse, so it is plain");
    const full = root.querySelector("details pre.code code");
    assert.equal(full.textContent, line.full);
    assert.deepEqual(JSON.parse(full.textContent), { blob: "y".repeat(S.PAGE_ARGS_SHOWN + 500) });
});

// --- nothing the page wrote becomes clickable ---

test("an address, a link and a @tool: pointer in the arguments draw no button, anchor or link element of the kind linkifyHtml makes, anywhere on the card", async () => {
    const args = { a: "window-ml:settings/extension/permissions/policies", b: "https://evil.example/x?y=1", c: "@tool:add_item", d: "see @tool:add_item:out and http://x.example/" };
    const { w, line } = await cardWorld(args, "pca5");
    const card = w.shadow.querySelector(".page-ask");
    const block = card.querySelector(".page-ask-args pre.code code");
    assert.equal(block.textContent, line.shown, "the text is there, unchanged");
    assert.ok(block.textContent.includes("https://evil.example/x?y=1") && block.textContent.includes("@tool:add_item"));
    assert.equal(card.querySelector(".page-ask-args").querySelectorAll("a,button:not(.page-ask-view),[role=link],[role=button],[tabindex]").length, 0, "no control in the arguments but the view toggle");
    for (const sel of ["a", "a.out-link", ".out-link", "[data-ptr]", "[data-raw]", "[data-slot]", "[role=link]", "[href]", ".hljs-link", ".hljs-link-dead"]) assert.equal(card.querySelectorAll(sel).length, 0, `no ${sel} on the card`);
    // A click on the text opens nothing.
    const before = w.openChatCalls?.length ?? 0;
    block.click();
    await w.tick();
    assert.equal(w.openChatCalls?.length ?? 0, before);
});
