// current-kept-names.test.mjs — a name an approved exec leaves that holds part of `ml.current`: what a later read-only exec can be given of it.

import test from "node:test";
import assert from "node:assert/strict";
import { guardCurrent, CURRENT_READ_ONLY } from "../src/agent/current-read-only.ts";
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
