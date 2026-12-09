// view-compile-worker.test.mjs — the worker's side of compiling a view (sw-view-compile.ts): the handle resolved under
// the run's own claim, both levels in one answer, the view id minted, and the answer text (docs/spec/
// PROVENANCE_TEMPLATES.md, "Two levels", "What the model gets back", "State" and the red-team rows on the compile answer
// as an oracle). Every row also checks that no byte of a held value reaches the answer.
import { test } from "node:test";
import assert from "node:assert/strict";

const { compileView, compileAnswerText, resolveHandle, viewId, unknownHandle, compiled } = await import("../src/sw/sw-view-compile.ts");
const { toolToken } = await import("../src/util.ts");
const { isTokenShape } = await import("../src/pointers/token-id.ts");
const { VIEW_MAX_ERRORS } = await import("../src/view/view-node.ts");
const { checkTemplate } = await import("../src/view/view-compile.ts");

/** A marker inside every held value: an answer that carries it carries a value. */
const SECRET = "ZQXSECRET";
const RUN = "runA";
const MINT = { runHash: RUN, seq: 4, n: 0 };
const T = (inner) => `({ data }) => <Text>${inner}</Text>`;
const VALUE = { a: { b: `${SECRET}-b` }, items: [{ sku: `${SECRET}-sku` }] };

/** A json pointer of the run, holding `out` (and `full`/`value` when given). */
const ptr = (seq, fields) => ({ id: toolToken(RUN, seq), tool: "fetch_url", kind: "json", t: 0, step: seq, out: JSON.stringify(VALUE), ...fields });
/** The run's own pointers, and the stored values it holds; any other key's read throws, as `readStoredText` does. */
const held = (pointers, stored = {}) => {
    const byId = new Map(pointers.map(p => [p.id, p]));
    return {
        pointer: (id) => byId.get(id) ?? null,
        readStored: async (key) => {
            if (!Object.hasOwn(stored, key)) throw new Error(`the run does not hold ${key}: ${SECRET}`);
            return stored[key];
        },
    };
};
const h = (p) => `@tool:${p.id}`;
/** Neither the result nor its text carries any held value's bytes. */
const noValue = (r, why) => {
    assert.ok(!JSON.stringify(r).includes(SECRET), `${why}: a value reached the answer: ${JSON.stringify(r)}`);
    assert.ok(!compileAnswerText(r).includes(SECRET), `${why}: a value reached the answer text`);
};

// --- a view that compiles: the record and its id ---

test("a template that fits the value compiles to the record: the view id, the handle, the shape and the outline", async () => {
    const p = ptr(1);
    const r = await compileView(T("{data.a.b}"), h(p), MINT, held([p]));
    assert.deepEqual(r, { view: viewId(MINT), handle: h(p), requires: "{ a: { b: string } }", draws: "Text[data.a.b]" });
    assert.ok(compiled(r));
    noValue(r, "compiled");
});

test("the view id is deterministic, differs by step and by call, and is never the step's pointer id", () => {
    const id = viewId(MINT);
    assert.match(id, /^@view:/);
    assert.ok(isTokenShape(id.slice("@view:".length)), "a view id has a pointer id's shape, so the same readers parse it");
    assert.equal(viewId({ ...MINT }), id, "the same mint gives the same id: a replay mints it again");
    const others = [viewId({ ...MINT, seq: 5 }), viewId({ ...MINT, n: 1 }), viewId({ ...MINT, runHash: "runB" })];
    assert.equal(new Set([id, ...others]).size, 4, "seq, n and the run each change the id");
    for (let seq = 0; seq < 50; seq++)
        for (let n = 0; n < 3; n++)
            assert.notEqual(viewId({ runHash: RUN, seq, n }).slice(6), toolToken(RUN, seq), `seq ${seq}, n ${n}: a view id is not the step's pointer id`);
});

test("the stored whole is read in preference to the preview, and the fuller capture in preference to what the model saw", async () => {
    const cut = JSON.stringify(VALUE).slice(0, 20);
    const stored = ptr(1, { out: cut, value: "v:whole" });
    const r1 = await compileView(T("{data.items[0].sku}"), h(stored), MINT, held([stored], { "v:whole": JSON.stringify(VALUE) }));
    assert.ok(compiled(r1), JSON.stringify(r1));
    const full = ptr(2, { out: cut, full: JSON.stringify(VALUE) });
    const r2 = await compileView(T("{data.items[0].sku}"), h(full), MINT, held([full]));
    assert.ok(compiled(r2), JSON.stringify(r2));
    noValue(r1, "stored"); noValue(r2, "full");
});

// --- a handle the run does not hold: one text, whatever the reason ---

test("unknown handle: absent, forged, another run's and a stored read the claim refuses all answer the same text", async () => {
    const mine = ptr(1);
    const theirs = { ...ptr(1), id: toolToken("runB", 1) };
    const refused = ptr(2, { value: "v:not-held" });
    const gone = ptr(3, { value: "v:evicted" });
    const run = held([mine, refused, gone]);
    const forged = toolToken(RUN, 999);
    const cases = [
        ["absent", `@tool:${toolToken(RUN, 7)}`],
        ["forged", `@tool:${forged}`],
        ["another run's", h(theirs)],
        ["a stored value the claim refuses", h(refused)],
        ["a stored value that is gone", h(gone)],
    ];
    for (const [why, handle] of cases) {
        const r = await compileView(T("{data.a.b}"), handle, MINT, run);
        assert.deepEqual(r, { errors: [{ line: 0, col: 0, text: unknownHandle(handle) }], more: 0 }, why);
        assert.equal(compileAnswerText(r), `not compiled, 1 error\nunknown handle ${handle}`, why);
        noValue(r, why);
    }
});

test("a handle that is not one @tool:<id> string is a syntax error, before any lookup: labels, aliases and the output's own forms", async () => {
    const p = ptr(1);
    let asked = 0;
    const run = { pointer: (id) => { asked++; return id === p.id ? p : null; }, readStored: async () => { asked++; throw new Error("x"); } };
    for (const handle of [p.id, `tool:${p.id}`, `@tool:${p.id}:in`, `@tool:${p.id} `, ` @tool:${p.id}`, "@tool:the pricing table", "@tool:", `@view:${p.id}`, `@tool:${p.id}.items`, `@tool:${p.id}\n`, `{ "handle": "@tool:${p.id}" }`]) {
        const r = await compileView(T("{data.a.b}"), handle, MINT, run);
        assert.ok(!compiled(r), handle);
        assert.deepEqual(r.errors, [{ line: 0, col: 0, text: "a handle is one @tool:<id> string, as a step's result names it" }], JSON.stringify(handle));
    }
    assert.equal(asked, 0, "a malformed handle reads nothing the run holds");
});

test("a pointer that is not JSON names its kind and nothing it holds", async () => {
    for (const [kind, said] of [["text", "text"], ["table", "table"], ["image", "an image"], ["code", "code"]]) {
        const p = ptr(1, { kind, out: `${SECRET} ${kind}` });
        const r = await compileView(T("{data.a.b}"), h(p), MINT, held([p]));
        assert.deepEqual(r.errors, [{ line: 0, col: 0, text: `${h(p)} holds ${said}, not JSON; a view binds a JSON value in this version` }], kind);
        noValue(r, kind);
    }
});

test("a json pointer whose text does not parse (cut, or not JSON) says so with none of its text, not even the parser's quote", async () => {
    for (const out of [`{"k": "${SECRET}`, `${SECRET}`, `{"a": 1} ${SECRET}`, `[${SECRET}]`]) {
        const p = ptr(1, { out });
        const r = await compileView(T("{data.a.b}"), h(p), MINT, held([p]));
        assert.deepEqual(r.errors, [{ line: 0, col: 0, text: `${h(p)} does not hold one whole JSON value (its result was cut, or it is not JSON)` }], out);
        noValue(r, out);
    }
    // a stored whole that does not parse answers the same
    const s = ptr(2, { value: "v:bad" });
    const r = await resolveHandle(h(s), held([s], { "v:bad": `{"${SECRET}"` }));
    assert.match(r.error, /does not hold one whole JSON value/);
    assert.ok(!r.error.includes(SECRET));
});

// --- one answer for both levels ---

test("level 1's errors come back beside an error about the handle, the handle's first; level 2 runs only on a held value", async () => {
    const tpl = "({ data }) => <Foo>{data.nope}</Foo>";
    const handle = `@tool:${toolToken(RUN, 7)}`;
    const r = await compileView(tpl, handle, MINT, held([]));
    assert.equal(r.errors[0].text, unknownHandle(handle));
    assert.equal(r.errors[0].line, 0);
    assert.ok(r.errors.slice(1).some(e => /unknown component Foo/.test(e.text) && e.line === 1), JSON.stringify(r.errors));
    assert.ok(!r.errors.some(e => /has no key/.test(e.text)), "no level-2 error without a value");
    assert.equal(compileAnswerText(r).split("\n")[1], unknownHandle(handle), "the handle's line carries no L0:0 place");
});

test("past the cap the answer keeps the first errors and counts the rest, the handle's error included in the count", async () => {
    const p = ptr(1);
    const many = (k) => T(Array.from({ length: k }, (_, i) => `{data.k${i}}`).join(""));
    const r = await compileView(many(VIEW_MAX_ERRORS + 3), h(p), MINT, held([p]));
    assert.equal(r.errors.length, VIEW_MAX_ERRORS);
    assert.equal(r.more, 3);
    assert.deepEqual(r.errors.map(e => e.text.match(/"(k\d+)"/)[1]), Array.from({ length: VIEW_MAX_ERRORS }, (_, i) => `k${i}`), "the first errors, in position order");
    const lines = compileAnswerText(r).split("\n");
    assert.equal(lines[0], `not compiled, ${VIEW_MAX_ERRORS + 3} errors`);
    assert.equal(lines.at(-1), "+3 more");
    assert.equal(lines.length, VIEW_MAX_ERRORS + 2);
    noValue(r, "many");
    // exactly at the cap: no "more" line
    const r2 = await compileView(many(VIEW_MAX_ERRORS), h(p), MINT, held([p]));
    assert.equal(r2.more, 0);
    assert.ok(!compileAnswerText(r2).includes("more"));
    // a handle error beside many level-1 errors: it stays first and is counted
    const l1 = "({ data }) => <Stack>" + Array.from({ length: VIEW_MAX_ERRORS + 1 }, () => "<Foo />").join("") + "</Stack>";
    const handle = `@tool:${toolToken(RUN, 7)}`;
    const r3 = await compileView(l1, handle, MINT, held([]));
    assert.equal(r3.errors[0].text, unknownHandle(handle));
    assert.equal(r3.errors.length + r3.more, 1 + checkTemplate(l1).errors.length);
});

// --- the answer as text ---

test("the answer text: three lines for a compiled view; a count, the placed lines and the rest for errors", async () => {
    assert.equal(compileAnswerText({ view: "@view:abc", handle: "@tool:def", requires: "{ a: string }", draws: "Text[data.a]" }),
        "compiled @view:abc for @tool:def\nrequires { a: string }\ndraws Text[data.a]");
    assert.equal(compileAnswerText({ errors: [{ line: 2, col: 5, text: "x" }], more: 0 }), "not compiled, 1 error\nL2:5 x");
    assert.equal(compileAnswerText({ errors: [{ line: 0, col: 0, text: "h" }, { line: 1, col: 1, text: "y" }], more: 4 }),
        "not compiled, 6 errors\nh\nL1:1 y\n+4 more");
    const p = ptr(1);
    const text = compileAnswerText(await compileView(T("{data.a.b}"), h(p), MINT, held([p])));
    assert.ok(!/ {2}/.test(text), "model-facing text carries no run of two spaces");
});
