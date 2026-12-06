// Click-to-copy (src/sidebar/clipboard.ts): one helper for the shell's menu, the Hash chip and the step's pointer chip,
// and a chip that says "copied" only when something was copied.
import { test, before, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { createRequire } from "node:module";
const require_ = createRequire(import.meta.url);

let h, render, TokenChip, copyText, doc;
before(async () => {
    const dom = new JSDOM("<!doctype html><html><body><div id='root'></div></body></html>", { pretendToBeVisual: true, url: "https://extension.test/" });
    globalThis.window = dom.window;
    globalThis.document = dom.window.document;
    globalThis.Node = dom.window.Node;
    globalThis.HTMLElement = dom.window.HTMLElement;
    doc = dom.window.document;
    ({ h, render } = require_("preact"));
    ({ copyText } = await import("../src/sidebar/clipboard.ts"));
    ({ TokenChip } = await import("../src/sidebar/transcript/agent-detail.tsx"));
});

let copied;
/** Make the page's clipboard: `api` is the async API (absent, resolving or rejecting), `exec` what `execCommand("copy")` answers. */
function clipboard({ api, exec }) {
    copied = [];
    Object.defineProperty(globalThis, "navigator", { configurable: true, value: api === "absent" ? {} : { clipboard: { writeText: (t) => (api === "reject" ? Promise.reject(new Error("blocked")) : (copied.push(t), Promise.resolve())) } } });
    doc.execCommand = (cmd) => { assert.equal(cmd, "copy"); const ta = doc.querySelector("textarea"); if (exec) copied.push(ta.value); return exec; };
}
beforeEach(() => render(null, doc.getElementById("root")));

// --- copyText ---

test("copyText uses the async API when it works", async () => {
    clipboard({ api: "ok", exec: false });
    await copyText("abc");
    assert.deepEqual(copied, ["abc"]);
});

test("copyText falls back to the textarea when the API is absent or rejects, and rejects when that fails too", async () => {
    for (const api of ["absent", "reject"]) {
        clipboard({ api, exec: true });
        await copyText("x");
        assert.deepEqual(copied, ["x"], api);
        clipboard({ api, exec: false });
        await assert.rejects(copyText("x"), /execCommand copy failed/, api);
        assert.equal(doc.querySelector("textarea"), null, "the textarea is removed either way");
    }
});

// --- the step's pointer chip ---

const chip = async (exec) => {
    clipboard({ api: "absent", exec });
    const host = doc.getElementById("root");
    render(h(TokenChip, { token: "abc123" }), host);
    const before = host.querySelector(".tok-chip-icon").innerHTML;
    host.querySelector("button").click();
    await new Promise((r) => setTimeout(r, 20));
    return { changed: host.querySelector(".tok-chip-icon").innerHTML !== before };
};

test("the pointer chip shows the copied tick when the copy worked, and copies the full @tool: form", async () => {
    assert.equal((await chip(true)).changed, true);
    assert.deepEqual(copied, ["@tool:abc123"]);
});

test("the pointer chip does NOT show the copied tick when the copy failed", async () => {
    assert.equal((await chip(false)).changed, false);
});
