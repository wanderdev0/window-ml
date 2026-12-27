// no-tab-missing-names.test.mjs — the refusal of an `exec` that uses names the JS sandbox lacks, in a run with no tab
// or the page's (no-tab.ts `SANDBOX_LACKS`, `PAGE_NAMES`, `noTabExecMissing`; docs/spec/JS_SANDBOX.md, "The text"): the list is
// held equal to the real engine, and which uses count. Where the refusal lands in a run: js-sandbox-routing.test.mjs.
import { test } from "node:test";
import assert from "node:assert/strict";

const { default: variant } = await import("@jitl/quickjs-ng-wasmfile-release-sync");
const { newQuickJSWASMModuleFromVariant } = await import("quickjs-emscripten-core");
const { runCell } = await import("../src/js-sandbox/js-cell.ts");
const { PAGE_NAMES, SANDBOX_LACKS, missingInSandbox, namesPage, noTabExecMissing } = await import("../src/sw/no-tab.ts");
const { scriptNames } = await import("../src/sw/js-names.ts");

const missing = (js) => missingInSandbox(scriptNames(js));

// --- the list is what the sandbox lacks ---

/** Node's own globals, which no page has. */
const NODE_ONLY = new Set(["process", "global", "Buffer", "setImmediate", "clearImmediate"]);

test("the list is what the sandbox lacks: no listed name is in it, and every other standard name is", async () => {
    // pin: a standard name Node lacks is not noticed here. Node's global names stand for the standard ones: a new one is a red row here until it is listed or the sandbox has it.
    const standard = Object.getOwnPropertyNames(globalThis).filter((n) => !NODE_ONLY.has(n));
    assert.ok(standard.includes("URL") && standard.includes("Math") && standard.length > 100, "the names were read");
    const names = [...new Set([...standard, ...SANDBOX_LACKS])];
    const r = await runCell(await newQuickJSWASMModuleFromVariant(variant), `return ${JSON.stringify(names)}.filter((n) => !(n in globalThis))`);
    assert.equal(r.ok, true, r.message);
    assert.deepEqual([...r.value].sort(), [...SANDBOX_LACKS].sort());
});

test("the sandbox has none of the page's names, and they are not in the list", async () => {
    assert.deepEqual([...PAGE_NAMES], ["document", "window", "location"]);
    const r = await runCell(await newQuickJSWASMModuleFromVariant(variant), `return ${JSON.stringify([...PAGE_NAMES])}.filter((n) => n in globalThis)`);
    assert.equal(r.ok, true, r.message);
    assert.deepEqual([...r.value], []);
    assert.deepEqual([...PAGE_NAMES].filter((n) => SANDBOX_LACKS.has(n)), []);
});

// --- which uses count ---

test("a use counts, once a name, in source order: a call, a construction, a bare read, inside a function", () => {
    assert.deepEqual(missing("return new URL('https://a.example/').host"), ["URL"]);
    assert.deepEqual(missing("const f = () => atob('YQ=='); new Intl.NumberFormat(); atob('Yg=='); return f"), ["atob", "Intl"]);
});

test("a name the script declares itself is not missing: a const, a function, a class, a parameter, a catch", () => {
    for (const js of ["const URL = 1; return URL", "function atob(x) { return x } return atob(1)", "class Blob {} return new Blob()",
        "return ((URL) => URL)(1)", "try { x() } catch (URL) { return URL }", "const { Intl } = { Intl: 1 }; return Intl"])
        assert.deepEqual(missing(js), [], js);
});

test("a property, a key, a string, a template's text and a comment holding a name are not uses", () => {
    for (const js of ["return x.URL", "return { URL: 1 }", "return 'URL'", "return `URL`", "/* URL */ return 1 // new URL()", "return x?.URL.host"])
        assert.deepEqual(missing(js), [], js);
});

test("a script that asks a name's typeof, or assigns it, has its own answer for it", () => {
    for (const js of ["return typeof URL", "return typeof URL === 'undefined' ? 0 : new URL('https://a.example/').host", "URL = class {}; return new URL()"])
        assert.deepEqual(missing(js), [], js);
    assert.deepEqual(missing("if (typeof URL === 'undefined') return 0; return new Intl.Collator()"), ["Intl"], "the test covers its own name only");
});

test("names the sandbox has, the page's roots, and a script that does not parse are not in it", () => {
    for (const js of ["return new Map([[Math.PI, JSON.stringify([1])]])", "return document.title + window.name + location.href", "return new URL("])
        assert.deepEqual(missing(js), [], js);
});

test("a name reached through globalThis is not seen (the stated limit)", () => {
    assert.deepEqual(missing('return new globalThis["URL"]("https://a.example/")'), []);
    assert.deepEqual(missing('return new globalThis.URL("https://a.example/")'), []);
});

test("each page name counts when it is used, and under the same exclusions does not", () => {
    for (const n of PAGE_NAMES) {
        for (const js of [`return ${n}`, `return ${n}.x`, `const f = () => ${n}.x; return f`]) assert.equal(namesPage(scriptNames(js)), true, js);
        for (const js of [`const ${n} = 1; return ${n}`, `return ((${n}) => ${n})(1)`, `${n} = 1; return ${n}`, `return x.${n}`, `return { ${n}: 1 }`,
            `return '${n}'`, `/* ${n} */ return 1`, `return typeof ${n} === 'undefined' ? 0 : ${n}.x`, `return globalThis.${n}`, `return ${n}(`])
            assert.equal(namesPage(scriptNames(js)), false, js);
    }
});

// --- the text ---

test("the text names what is missing, and python_exec only for a run that has it", () => {
    assert.equal(noTabExecMissing(["URL"], { python: false }), "Error: this run has no tab, so this script would run in a sandbox that has no `URL`. Nothing ran. Write it without `URL`.");
    assert.equal(noTabExecMissing(["URL"], { python: true }), "Error: this run has no tab, so this script would run in a sandbox that has no `URL`. Nothing ran. Write it without `URL`. Or use `python_exec`.");
    assert.equal(noTabExecMissing(["URL", "Intl"], { python: false }), "Error: this run has no tab, so this script would run in a sandbox that has no `URL`, `Intl`. Nothing ran. Write it without them.");
});

test("five names are spelled out and the rest counted", () => {
    const n = ["URL", "Intl", "atob", "btoa", "fetch", "crypto", "Blob"];
    assert.match(noTabExecMissing(n.slice(0, 5), { python: false }), /no `URL`, `Intl`, `atob`, `btoa`, `fetch`\. Nothing/);
    assert.match(noTabExecMissing(n, { python: false }), /`fetch` and 2 more\. Nothing/);
});
