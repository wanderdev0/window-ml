// current-kept-names.test.mjs — a name an approved exec leaves that holds part of `ml.current`: what a later read-only exec can be given of it.

import test from "node:test";
import assert from "node:assert/strict";
import { guardCurrent, CURRENT_READ_ONLY } from "../src/agent/current-read-only.ts";
import { runOn } from "./isolated-harness.mjs";
import { buildCopy, checkCopy, takeCopy } from "../src/readonly-exec/name-copy.ts";

const snapshot = () => guardCurrent({ run: { step: 2 }, usage: { calls: [{ prompt: 5 }] }, messages: [{ role: "user", content: "hi" }] });
const again = (v) => { const c = takeCopy(v, 9999); return "why" in c ? c.why : buildCopy(checkCopy(c.copy)); };

// --- a kept name and the guard on ml.current ---

// pin: the guard is a Proxy and a Proxy has no copy, so a later read-only exec that reads the name is put to the person
test("a name that holds part of ml.current itself has no copy, alone or inside another value", () => {
    const cur = snapshot();
    assert.equal(again(cur.usage), "kind");
    assert.equal(again({ mine: 1, usage: cur.usage }), "kind");
});

test("a name that holds data taken out of ml.current has a copy, and the snapshot still refuses a write", () => {
    const cur = snapshot();
    assert.deepEqual(again(cur.messages.map((m) => ({ role: m.role, content: m.content }))), [{ role: "user", content: "hi" }]);
    assert.deepEqual(again({ ...cur.run }), { step: 2 });
    assert.equal(again(cur.usage.calls[0].prompt), 5);
    assert.throws(() => { cur.run.step = 3; }, { message: CURRENT_READ_ONLY });
});

// --- what a later read-only exec does with such a name, in a real run ---

test("a later read-only exec that reads a kept part of ml.current asks, and one that reads data taken out of it is answered with no card", { timeout: 30000 }, async () => {
    const asked = [];
    const first = "const whole = ml.current.run, spread = { ...ml.current.run }, taken = ml.current.messages.map((m) => m.role); globalThis.mark = 1; taken.length";
    const { results } = await runOn("userScripts", [first, "taken[0]", "spread.id === undefined", "whole.id === undefined", "typeof taken"].map((js) => ({ name: "exec", script: () => js })), {
        fetches: [], configExtra: { autoApproveReadonly: true }, onApproval: (e) => { asked.push(e.arguments?.js); return true; },
    });
    assert.deepEqual(asked, [first, "whole.id === undefined"], "only the script that made the names and the one that reads the kept part ask");
    assert.deepEqual(results.map((r) => r.split("\n\n(Ran in")[0]), ["3", "system", "false", "false", "object"]);
});
