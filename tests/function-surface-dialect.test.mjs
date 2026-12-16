// function-surface-dialect.test.mjs — every code snippet the function surface's switch-on texts give the model, taken
// from the texts themselves and RUN in the read-only dialect over a page: each is free (no ask, no NotInDialect) and
// returns what its sentence claims (docs/spec/FUNCTION_SURFACE.md, "What the model reads"). Its own file: it puts a
// jsdom page on the globals, which the DOM helpers read.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { JSDOM } from "jsdom";

const PAGE = `<!doctype html><body>
  <ul id="fruit"><li>Apple $1</li><li>Pear $2</li><li>Plum $3</li></ul>
  <button aria-label="Delete row" id="del"><svg></svg></button>
  <div role="checkbox" aria-checked="true" aria-label="Done" id="done"></div>
  <input id="q" placeholder="Search">
</body>`;
const dom = new JSDOM(PAGE, { url: "https://site.example/" });
globalThis.window = dom.window;
for (const k of ["document", "Element", "HTMLElement", "Node", "ShadowRoot", "HTMLIFrameElement", "DocumentFragment", "NodeFilter", "getComputedStyle"]) {
    if (dom.window[k] !== undefined) globalThis[k] = k === "getComputedStyle" ? dom.window.getComputedStyle.bind(dom.window) : dom.window[k];
}

const { queryAll, clickSelector } = await import("../src/dom/dom.ts");
const { accessibleName, roleOf, ariaState } = await import("../src/dom/a11y.ts");
const { evalReadonly } = await import("../src/readonly-exec.ts");
const { STEP2_CODE } = await import("../src/agent/prompts.ts");
const { EXEC_SURVEY_NOTE } = await import("../src/tools/tool-details.ts");

/** The page's `ml.queryAll` and `ml.a11y` as `injected.ts` defines them. */
const ml = { queryAll, a11y: (el) => ({ role: roleOf(el), name: accessibleName(el), state: ariaState(el), selector: clickSelector(el) }) };
/** A snippet run as a read-only survey: it resolves (free) or throws (an ask, NotInDialect, an error). */
const survey = async (js) => (await evalReadonly(js, dom.window.document, ml)).value;
/** The backticked spans of a text that call `ml`. */
const snippets = (text) => [...text.matchAll(/`([^`]*ml\.[^`]*)`/g)].map((m) => m[1]);

// --- the snippets the switch-on texts give the model ---

test("ml.a11y here is injected.ts's: the same four helpers, the same four fields", () => {
    const src = readFileSync(new URL("../src/injected.ts", import.meta.url), "utf8");
    assert.match(src, /a11y: \(el: Element\)[^\n]*=>\s*\(\{ role: roleOf\(el\), name: accessibleName\(el\), state: ariaState\(el\), selector: clickSelector\(el\) \}\)/);
});

test("step 2's snippets run free: the :contains form anchors on visible text, ml.a11y names a control with no text", async () => {
    const [contains, a11y] = snippets(STEP2_CODE.replace(/\n\s+/g, " "));
    assert.equal(contains, `ml.queryAll('sel:contains("text")')`);
    assert.equal(a11y, "ml.a11y(el)");
    const found = await survey(`${contains.replace("sel", "li").replace("text", "Pear")}.map(el => el.textContent)`);
    assert.deepEqual(found, ["Pear $2"], "anchors on the visible text");
    const named = await survey(`ml.queryAll('#del').map(el => ${a11y})[0]`);
    assert.equal(named.name, "Delete row", "an icon button with no visible text gets its accessible name");
});

test("exec's survey note runs free and gives each control's role, name, state and selector", async () => {
    const [js] = snippets(EXEC_SURVEY_NOTE);
    assert.equal(js, "ml.queryAll(sel).map(el => ml.a11y(el))");
    const rows = await survey(js.replace("(sel)", "('button, [role=checkbox], input')"));
    assert.equal(rows.length, 3);
    for (const r of rows) assert.deepEqual(Object.keys(r).sort(), ["name", "role", "selector", "state"]);
    assert.deepEqual(rows.map((r) => [r.role, r.name, r.selector]), [["button", "Delete row", "#del"], ["checkbox", "Done", "#done"], ["textbox", "Search", "#q"]]);
    assert.match(rows[1].state, /checked/, "a control's state is read");
});

// --- the forms the spec names for pageInfo (FUNCTION_SURFACE.md, the slice 1 table) ---

test("pageInfo's function form: document.URL and document.title run free and return the page's URL and title", async () => {
    assert.equal(await survey("document.URL"), "https://site.example/", "the page's own URL, free");
    assert.equal(await survey("document.title"), dom.window.document.title, "the page's title, free");
});

test("location is not a free form: every spelling of it asks (the dialect denies it)", async () => {
    for (const js of ["location.href", "document.location.href", "window.location.href"]) {
        await assert.rejects(survey(js), (e) => e?.constructor?.name === "Denied", `${js} is denied, so the cell goes to the approval card`);
    }
    }
});

// --- the snippets the result hints give the model (slice 1b, survey-hints.ts) ---

test("`where`'s snippet runs free and returns the page's URL, the place the sentence says it checks", async () => {
    const { SURVEY_HINTS } = await import("../src/tools/survey-hints.ts");
    const text = SURVEY_HINTS.where((n) => n === "exec");
    const [js] = [...text.matchAll(/`([^`]+)`/g)].map((m) => m[1]);
    assert.equal(js, "location.href");
    assert.equal(await survey(js), "https://site.example/", "free (it resolves: no ask, no NotInDialect) and the page's own URL");
});
