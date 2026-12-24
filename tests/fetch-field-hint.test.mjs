// fetch-field-hint.test.mjs — the sentence a script's error carries when it called a field of an ml.fetch result as a
// method: the words, when they apply, and the two hosts of a read-only survey that need no built worker. The page's own
// exec is in agent.test.js, the strict page's in exec-expect-note.test.mjs, the JS sandbox's in js-sandbox-routing.test.mjs.
import { test } from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { fetchFieldHint, fetchFieldSentence } from "../src/ml/fetch-field-hint.ts";
import { evalReadonlyInWorker } from "../src/sw/sw-readonly.ts";
import { registerRun, endRun, runDelegatedTool } from "../src/agent/run-delegation.ts";

const JS = "const r = await ml.fetch('https://a.example/x'); return r.text()";
/** The same mistake with nothing requested: the hint reads the script's text, so the fetch need not run. */
const OFFLINE = "const r = { text: 'body' };\nif (r.none) ml.fetch('https://a.example/x');\nreturn r.text()";

// --- the words, and when they apply ---

test("each field's sentence, whole", () => {
    assert.equal(fetchFieldSentence("text"), " If this is an ml.fetch result, text is already the value, not a method: read it without the parentheses.");
    assert.equal(fetchFieldSentence("json"), " If this is an ml.fetch result, json is already the value, not a method: read it without the parentheses. It is undefined when the body is not JSON or was cut short.");
    assert.equal(fetchFieldSentence("markdown"), " If this is an ml.fetch result, markdown is already the value, not a method: read it without the parentheses. It is undefined when there is no Markdown form.");
});

test("the engine's and the dialect's wording both match, for each field, however the script spells the call", () => {
    for (const field of ["text", "json", "markdown"]) {
        for (const msg of [`TypeError: r.${field} is not a function`, `(intermediate value).${field} is not a function`, `${field} is not a function on this value`]) {
            for (const js of [JS, "(await ml.fetch(u)).x()", "ml . fetch (u)", "window.ml.fetch(u)"]) assert.equal(fetchFieldHint(msg, js), fetchFieldSentence(field), `${msg} / ${js}`);
        }
    }
});

test("no sentence for another error, another member, or a script that never calls ml.fetch", () => {
    for (const msg of ["r.map is not a function", "r.context is not a function", "text is not defined", "r.blob is not a function", ""]) assert.equal(fetchFieldHint(msg, JS), "", msg);
    for (const js of ["const r = await fetch(u); return r.text()", "html.fetch(u).text()", "ml.fetch", "ml.fetchAll(u)", ""]) assert.equal(fetchFieldHint("r.text is not a function", js), "", js);
});

// --- the read-only survey, in the worker and in the page ---

test("a worker survey's error carries the sentence after its line and before the excerpt, in the text and the drawn cell", async () => {
    const r = await evalReadonlyInWorker({ js: OFFLINE }, { ml: { fetch: () => { throw new Error("not reached"); } } });
    assert.equal(r.kind, "answered");
    assert.ok(r.result.startsWith(`Error: text is not a function on this value (line 3)${fetchFieldSentence("text")}`), r.result);
    assert.equal(r.renderOut.error, r.result.replace(/^Error: /, ""));
    const without = await evalReadonlyInWorker({ js: "const r = { text: 'body' };\nreturn r.text()" }, { ml: {} });
    assert.match(without.result, /^Error: text is not a function on this value \(line 2\)/);
    assert.doesNotMatch(without.result, /ml\.fetch result/);
});

test("a page survey's error carries it too", async () => {
    const dom = new JSDOM("<p>a</p>");
    const [prevDoc, prevEl] = [globalThis.document, globalThis.Element];
    globalThis.document = dom.window.document; globalThis.Element = dom.window.Element;
    try {
        registerRun("hint", [{ name: "exec", description: "", parameters: { type: "object", properties: {} }, requiresApproval: true, capabilities: [], run: () => "NOT CALLED" }]);
        const env = await runDelegatedTool("hint", "exec", { js: OFFLINE }, { readonlyTry: true });
        assert.equal(env.readonly, true);
        assert.ok(env.result.includes(`(line 3)${fetchFieldSentence("text")}`), env.result);
    } finally { endRun("hint"); globalThis.document = prevDoc; globalThis.Element = prevEl; }
});
