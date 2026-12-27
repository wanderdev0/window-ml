// files-edit-run.test.mjs — a whole run in the built worker: a model proposes a `files-edit` rule, the person's answer decides, and the run's next cell deletes an attached file or is refused.
import test from "node:test";
import assert from "node:assert/strict";
import { fileId } from "../src/pointers/file-pointer.ts";
import { OFFSCREEN, plain, wireRun } from "./ml-wire-harness.mjs";

const T = { timeout: 60000 };
const RULE = { consumer: "files-edit", effect: "allow", when: '(c) => c.op === "delete" && c.path.endsWith(".log")', label: "Delete old logs" };
const FILES = [{ name: "server.log", type: "text/plain", text: "boot ok\n" }, { name: "notes.txt", type: "text/plain", text: "keep me\n" }];

/** Play the proposal, then a cell that deletes both files as the sandbox's reader asks for it. `answer`: the person's, on the proposal's card. */
async function play({ files = FILES, answer = true } = {}) {
    const offered = [], cards = [], gone = [];
    const r = await wireRun(async (wire, bg, msg) => {
        const session = wire?.run ?? msg.run;
        for (const [i, f] of FILES.entries()) gone.push(plain(await bg.send({ type: "FILES_RUN_DELETE", session, path: `attached/${fileId(session, i + 1)}/${f.name}`, deleted: gone.filter((g) => g.ok).length }, { ...OFFSCREEN })));
    }, {
        store: true, ...(files ? { files } : {}),
        calls: [{ name: "propose_policy", args: RULE }, { name: "python_exec", args: { code: "import os" } }],
        respond: (c) => { const t = c.body?.tools?.find((x) => x.function?.name === "propose_policy"); if (t) offered.push(JSON.stringify(t.function)); },
        holdGates: (e) => e.tool === "propose_policy",
        onStep: async (bg, e) => {
            if (e.tool !== "propose_policy" || !e.awaitingApproval) return;
            cards.push(plain(e));
            void bg.send({ type: "SET_APPROVAL", payload: { runId: e.id, seq: e.seq, decision: answer } });
        },
    });
    return { ...r, offered, cards, gone };
}

test("with a file attached the rule is offered, its card names what it can cover, and once approved the cell deletes what it covers and nothing else", T, async () => {
    const { offered, cards, gone, toolResults } = await play();
    assert.match(offered[0], /files-edit/);
    assert.equal(cards.length, 1);
    assert.match(JSON.stringify(cards[0]), /Can cover 1 of the 2 files attached now:\\n- server\.log\\nA file attached later/);
    assert.match(toolResults[0], /^Added for this session: "Delete old logs"\. Matching deletes under attached\/ are now allowed/);
    assert.deepEqual(gone[0], { ok: { files: 1, folders: 0, hidden: 0 } });
    assert.equal(gone[1].fail, "forbidden");
    assert.match(gone[1].message, /^No grant allows delete on .*notes\.txt.* This call had already deleted 1 attached file\.$/);
});

test("a proposal the person denies adds nothing: every delete is refused", T, async () => {
    const { cards, gone } = await play({ answer: false });
    assert.equal(cards.length, 1);
    assert.deepEqual(gone.map((g) => g.fail), ["forbidden", "forbidden"]);
});

test("with no file attached the rule is neither offered nor put to the person", T, async () => {
    const { offered, cards, toolResults } = await play({ files: null });
    assert.ok(offered.length && offered.every((t) => !/files-edit/.test(t)));
    assert.equal(cards.length, 0);
    assert.match(toolResults[0], /has no attached file for a "files-edit" rule to cover/);
});
