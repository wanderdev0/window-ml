// files-edit-run.test.mjs — a whole run in the built worker: a model proposes a `files-edit` rule, the person's answer decides, and the run's next cell deletes an attached file, asks on its own step, or is refused.
import test from "node:test";
import assert from "node:assert/strict";
import { fileId } from "../src/pointers/file-pointer.ts";
import { OFFSCREEN, plain, wireRun } from "./ml-wire-harness.mjs";

const T = { timeout: 60000 };
const RULE = { consumer: "files-edit", effect: "allow", when: '(c) => c.op === "delete" && c.path.endsWith(".log")', label: "Delete old logs" };
const FILES = [{ name: "server.log", type: "text/plain", text: "boot ok\n" }, { name: "notes.txt", type: "text/plain", text: "keep me\n" }];

/** Play the proposal, then a cell that deletes both files as the sandbox's reader asks for it. `answer`: the person's, on the proposal's card; `deletes`: their answers, in order, on the cards of the cell's own deletes. */
async function play({ files = FILES, answer = true, deletes = [] } = {}) {
    const offered = [], cards = [], gone = [], asks = new Map();
    const r = await wireRun(async (wire, bg, msg) => {
        const session = wire?.run ?? msg.run;
        for (const [i, f] of FILES.entries()) gone.push(plain(await bg.send({ type: "FILES_RUN_DELETE", session, path: `attached/${fileId(session, i + 1)}/${f.name}`, deleted: gone.filter((g) => g.ok).length, caller: wire?.client }, { ...OFFSCREEN })));
    }, {
        store: true, ...(files ? { files } : {}),
        calls: [{ name: "propose_policy", args: RULE }, { name: "python_exec", args: { code: "import os" } }],
        respond: (c) => { const t = c.body?.tools?.find((x) => x.function?.name === "propose_policy"); if (t) offered.push(JSON.stringify(t.function)); },
        holdGates: (e) => e.tool === "propose_policy",
        onStep: async (bg, e) => {
            for (const a of e.asks ?? []) {
                if (a.state !== "pending" || asks.has(a.id)) continue;
                asks.set(a.id, { tool: e.tool, kind: a.kind, path: a.facts.path });
                void bg.send({ type: "SET_APPROVAL", payload: { runId: e.id, seq: e.seq, ask: a.id, decision: deletes[asks.size - 1] ?? false } });
            }
            if (e.tool !== "propose_policy" || !e.awaitingApproval) return;
            cards.push(plain(e));
            void bg.send({ type: "SET_APPROVAL", payload: { runId: e.id, seq: e.seq, decision: answer } });
        },
    });
    return { ...r, offered, cards, gone, asks: [...asks.values()] };
}

test("with a file attached the rule is offered, its card names what it can cover, and once approved the cell deletes what it covers and asks for the rest", T, async () => {
    const { offered, cards, gone, toolResults, asks } = await play();
    assert.match(offered[0], /files-edit/);
    assert.equal(cards.length, 1);
    assert.match(JSON.stringify(cards[0]), /Can cover 1 of the 2 files attached now:\\n- server\.log\\nA file attached later/);
    assert.match(toolResults[0], /^Added for this session: "Delete old logs"\. Matching deletes under attached\/ are now made without asking, unless /);
    assert.deepEqual(gone[0], { ok: { files: 1, folders: 0, hidden: 0 } });
    assert.equal(gone[1].fail, "forbidden");
    assert.match(gone[1].message, /^Deleting '\/files\/attached\/[^/]+\/notes\.txt' was declined\. This call had already deleted 1 attached file\.$/);
    assert.deepEqual(asks.map((a) => [a.tool, a.kind, a.path.split("/").pop()]), [["python_exec", "files-edit", "notes.txt"]]);
});

test("a proposal the person denies adds nothing: every delete asks on the cell's step, and the answer decides each", T, async () => {
    const { cards, gone, asks } = await play({ answer: false, deletes: [false, true] });
    assert.equal(cards.length, 1);
    assert.equal(asks.length, 2);
    assert.equal(gone[0].fail, "forbidden");
    assert.deepEqual(gone[1], { ok: { files: 1, folders: 0, hidden: 0 } });
});

test("with no file attached the rule is neither offered nor put to the person", T, async () => {
    const { offered, cards, toolResults } = await play({ files: null });
    assert.ok(offered.length && offered.every((t) => !/files-edit/.test(t)));
    assert.equal(cards.length, 0);
    assert.match(toolResults[0], /has no attached file for a "files-edit" rule to cover/);
});
