"use strict";
// The `@tool:` pointer macro — fantasy syntax models already write, made real by a LEXICAL pass.
//
// The tests that matter are the ones about what it must NOT touch. A macro that expands inside a string is
// worse than no macro at all: it turns a working program into a syntax error, and the single most likely
// place a model writes a pointer is inside a line it is logging.
import { test } from "node:test";
import assert from "node:assert";

const { expandPointers } = await import("../src/pointers/pointer-macro.ts");
const acorn = await import("acorn");

const x = (src) => expandPointers(src).code;
const ID = "a39f599";   // 7 chars: 6 of payload plus the check character

test("a bare pointer in code position becomes a dereference call", () => {
    assert.equal(x(`const v = @tool:${ID};`), `const v = ml.dereference("@tool:${ID}");`);
});

test("all three reference forms expand — id, bare tool name, quoted label", () => {
    assert.equal(x(`@tool:${ID}`), `ml.dereference("@tool:${ID}")`);
    assert.equal(x("@tool:python_exec"), 'ml.dereference("@tool:python_exec")');
    assert.equal(x('@tool:"the pricing table"'), 'ml.dereference("@tool:\\"the pricing table\\"")');
});

test("no `await` is inserted — the read is SYNCHRONOUS by the time the code runs", () => {
    // Every handle is resolved before the script starts (exec pre-resolves what this scanner found), so
    // `ml.dereference` is an ordinary call here. Inserting `await` would also break inside a non-async
    // callback, e.g. `list.map(x => @tool:a)`.
    assert.ok(!x(`@tool:${ID}`).includes("await"));
    assert.equal(x(`@tool:${ID}.split("\\n")`), `ml.dereference("@tool:${ID}").split("\\n")`);
});

/* ------------------------- what it must NOT touch ------------------------- */

test("a pointer inside a STRING is left alone — the C preprocessor rule", () => {
    // The failure this exists to prevent: expanding here produces `console.log("see ml.dereference("…")")`,
    // which is a syntax error, from a program that was fine.
    const src = `console.log("cited @tool:${ID} here");`;
    assert.equal(x(src), src);
    assert.equal(x(`const s = 'see @tool:${ID}';`), `const s = 'see @tool:${ID}';`);
});

test("…and inside a COMMENT, both kinds", () => {
    assert.equal(x(`// read @tool:${ID}\nconst a = 1;`), `// read @tool:${ID}\nconst a = 1;`);
    assert.equal(x(`/* @tool:${ID} */ const a = 1;`), `/* @tool:${ID} */ const a = 1;`);
});

test("…and inside a regex literal", () => {
    const src = `const re = /@tool:[a-f0-9]+/g;`;
    assert.equal(x(src), src);
});

test("a template literal is text, but ${…} is CODE", () => {
    // Both halves in one string, because getting one right and the other wrong is the likely bug.
    assert.equal(
        x("`literal @tool:python_exec and ${@tool:python_exec}`"),
        '`literal @tool:python_exec and ${ml.dereference("@tool:python_exec")}`');
});

test("nested template interpolation still comes back to the template", () => {
    assert.equal(
        x("`a ${`b ${@tool:python_exec} c`} d @tool:python_exec`"),
        '`a ${`b ${ml.dereference("@tool:python_exec")} c`} d @tool:python_exec`');
});

test("an escaped quote does not end the string it is in", () => {
    const src = `const s = "he said \\" @tool:${ID}";`;
    assert.equal(x(src), src, "the pointer is still inside the string");
});

test("division is not mistaken for a regex", () => {
    // `/` after a value is division; treating it as a regex would swallow the rest of the line and hide a
    // pointer that should have expanded.
    assert.equal(x(`const r = a / b; const v = @tool:python_exec;`),
        `const r = a / b; const v = ml.dereference("@tool:python_exec");`);
});

/* ------------------------- where a pointer is code, held to a real parser ------------------------- */

const PTR = `@tool:${ID}`, NAME = "P".repeat(PTR.length);
/** Where a script's pointers are code, as acorn reads it: each stands as a name of the same length, and the names are its answer. */
const codePlaces = (src) => {
    const at = [];
    const walk = (n) => {
        if (!n || typeof n !== "object") return;
        if (n.type === "Identifier" && n.name === NAME) at.push(n.start);
        for (const k in n) if (k !== "loc") walk(n[k]);
    };
    walk(acorn.parse(src.replaceAll(PTR, NAME), { ecmaVersion: "latest", allowReturnOutsideFunction: true, allowAwaitOutsideFunction: true }));
    return [...new Set(at)].sort((a, b) => a - b);
};
/** The same places, as the macro expanded them. */
const expandedPlaces = (src) => {
    let shift = 0;
    return expandPointers(src).expansions.map((e) => { const at = e.start - shift; shift += e.end - e.start - e.from.length; return at; });
};
const agrees = (src) => assert.deepEqual(expandedPlaces(src), codePlaces(src), src);

test("a regex literal is told from a division after every kind of code", () => {
    // What stands before the `/`, and whether a statement or a value follows there.
    const regex = ["", "return ", "typeof ", "void ", "throw ", "await ", "x in ", "x instanceof ", "if (x) ", "if (f(x)) ", "while (x) ", "for (;;) ", "with (x) ", "if (x) y(); else ",
        "x = ", "f(", "[", "x && ", "x ? ", "!", "x + ", "x => ", "{ } ", "if (x) { } ", "if (x) { y = {}; } ", "for (const a of b) { } ", "a++; "];
    const value = ["a ", "f(x) ", "(x) ", "a[0] ", "1 ", "1.5 ", '"s" ', "`t` ", "x.return ", "x.if(y) ", "x = {} ", "x = { a: {} } ", "x = [{}] ", "a++ ", "a-- ", "/r/ ", "/r/g.lastIndex ", `${PTR} `, "x.in ", "`${ {} }` ", "this "];
    const close = (s) => (s.endsWith("(") ? ")" : s.endsWith("[") ? "]" : s.endsWith("? ") ? " : 0" : "");
    for (const s of regex) agrees(`${s}/${PTR}/.test(s)${close(s)}; f(${PTR});`);
    for (const s of value) {
        agrees(`${s}/ ${PTR} / 2; f(${PTR});`);
        agrees(`${s}/ 2; f("/ ${PTR}"); ${PTR};`);
    }
    // acorn takes the `/` here for a regex; `x?.in` is a property, so it divides.
    assert.deepEqual(expandedPlaces(`x?.in / ${PTR} / 2`), [8]);
});

test("a comment between a value and its `/` changes nothing", () => {
    for (const s of ["a /* c */ ", "a // c\n", "f(x) /* ( */ "]) agrees(`${s}/ ${PTR} / 2`);
    for (const s of ["return /* a */ ", "if (x) // a\n"]) agrees(`${s}/${PTR}/.test(s)`);
});

test("an object or a block inside ${…} does not end it", () => {
    for (const s of [
        `\`\${ {a:1} + \`${PTR}\` } ${PTR}\`; ${PTR}`,
        `\`\${ f({ a: { b: ${PTR} } }) } ${PTR}\``,
        `\`\${ xs.map((x) => { return x + ${PTR}; }) } ${PTR}\`; f(${PTR})`,
        `\`\${ \`\${ {a:${PTR}} } ${PTR}\` } ${PTR}\``,
        `if (x) { y = \`\${z} ${PTR}\`; } ${PTR}`,
        `/* } */ \`\${ "}" + ${PTR} } ${PTR}\``,
    ]) agrees(s);
});

/** A repeatable source of scripts: nested statements and expressions, with pointers as code and inside regex literals. */
const scripts = (seed) => {
    const next = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
    const pick = (a) => a[Math.floor(next() * a.length)];
    const expr = (d) => {
        if (d <= 0) return pick(["a", "1", "'s'", "`t`", "this", PTR, `/${PTR}/`, `/[/]${PTR}/g`]);
        const e = () => expr(d - 1), s = () => stmt(d - 1);
        return pick([
            () => `${e()} / ${e()}`, () => `${e()} + ${e()}`, () => `(${e()})`, () => `[${e()}, ${e()}]`, () => `(a ?? ${e()})`,
            () => `({ k: ${e()}, m() { ${s()} } } / ${PTR})`, () => `(${e()} ? ${e()} : ${e()})`, () => `typeof ${e()}`,
            () => `(x => ${e()})`, () => `f(x => { ${s()} })`, () => `(function () { ${s()} } / ${e()})`,
            () => `(async function g() { ${s()} } / ${PTR})`, () => `(class { m() { ${s()} } } / ${PTR})`,
            () => `(class A extends B { p = {} / ${PTR}; } / ${PTR})`, () => `\`x\${${e()}}y\``, () => `\`\${{ k: ${e()} } / ${PTR}}\``,
            () => `a.in / ${e()}`, () => `a++ / ${e()}`, () => `a?.b / ${e()}`, () => `(${PTR} in ${e()})`,
        ])();
    };
    const stmt = (d) => {
        if (d <= 0) return pick(["a;", ";", `${PTR};`, `/${PTR}/.test(a);`]);
        const e = () => expr(d - 1), s = () => stmt(d - 1), re = `/${PTR}/.test(a);`;
        return pick([
            () => `x = ${e()};`, () => `${s()} ${s()}`, () => `{ ${s()} } ${re}`, () => `if (${e()}) { ${s()} } else ${s()}`,
            () => `for (const { q } of ${e()}) ${s()}`, () => `while (a) { ${s()} } ${re}`, () => `do { ${s()} } while (a);`,
            () => `function h(z = {}) { ${s()} } ${re}`, () => `class K { m() { ${s()} } get v() { return ${e()}; } } ${re}`,
            () => `try { ${s()} } catch { ${s()} } ${re}`, () => `try { ${s()} } catch (e) { } finally { ${s()} } ${re}`,
            () => `switch (a) { case ${e()}: { ${s()} } ${re} default: ${s()} }`, () => `const { r = ${e()} } = ${e()};`,
            () => `x = a ? { k: 1 } : { k: 2 } / ${PTR};`,
            () => `for (const ${pick(["async", "of", "q"])} of ${e()}) ${s()}`, () => `x = () => { ${s()} }\n${re}`,
            () => `l: while (a) { ${pick(["break", "continue", "break l", "debugger", "/* c */ continue l /* \n */"])}\n${re} }`,
            () => `function* y() { ${pick(["return", "yield", "x = yield", "return // c"])}\n${pick(["{ }", "function z() { }", "class Z { }", ""])} ${re} }`,
            () => `class K { #if() { ${s()} } p = a || {} / ${PTR}; q = a > {} / ${PTR}; static { ${s()} } m() { return this.#if() / ${e()}; } } ${re}`,
        ])();
    };
    return () => stmt(3);
};

test("generated scripts: the macro and the parser agree on every pointer", () => {
    const next = scripts(7);
    let read = 0;
    for (let i = 0; i < 3000; i++) {
        const src = next();
        let want;
        try { want = codePlaces(src); } catch { continue; }   // the generator may write what the grammar refuses
        assert.deepEqual(expandedPlaces(src), want, src);
        if (src.includes(PTR)) read++;
    }
    assert.ok(read > 1500, `only ${read} scripts were read`);
});

/* ------------------------- the bookkeeping ------------------------- */

test("source with no pointer is returned UNCHANGED and untouched", () => {
    // exec already works; a pass that rewrote pointer-free code would be pure downside.
    const src = `const s = "no pointers"; /* none */ const r = /x/g;`;
    const out = expandPointers(src);
    assert.equal(out.code, src);
    assert.deepEqual(out.expansions, []);
});

test("each expansion reports where it landed and what it came from", () => {
    // What a renderer marks, so a reader can hover the call and see the text the model wrote.
    const out = expandPointers(`f(@tool:${ID});`);
    assert.equal(out.expansions.length, 1);
    const e = out.expansions[0];
    assert.equal(e.from, `@tool:${ID}`);
    assert.equal(out.code.slice(e.start, e.end), `ml.dereference("@tool:${ID}")`);
});

test("a bare @ that is not a pointer is left alone", () => {
    assert.equal(x("const email = a@b;"), "const email = a@b;");
    assert.equal(x("@decorator\nclass X {}"), "@decorator\nclass X {}");
});

test("what it produces PARSES — the check the unexpanded source could never have", () => {
    for (const src of [
        `const v = await @tool:${ID}; console.log("@tool:${ID}", v);`,
        "`t ${@tool:python_exec}`",
        `[@tool:${ID}, @tool:python_exec].length`,
    ]) {
        const { code } = expandPointers(src);
        assert.doesNotThrow(() => acorn.parse(code, { ecmaVersion: "latest", allowAwaitOutsideFunction: true }),
            `should parse: ${code}`);
    }
});

/* ------------------------- adversarial: can the macro inject? ------------------------- */
// The expansion builds a string literal out of matched text, which is the one place a crafted payload could
// try to break out. Per the dialect rule, a new pattern that reaches an allowed method has to be probed for
// whether it can reach anything else.

test("a quoted label cannot break out of the generated string literal", () => {
    // The obvious attempt: close the argument and append a call.
    const evil = String.raw`@tool:"a\") + evil() + (\""`;
    const { code } = expandPointers(`const v = ${evil};`);
    // Whatever it produced must PARSE and must contain exactly one call to dereference — not a second call.
    assert.doesNotThrow(() => acorn.parse(code, { ecmaVersion: "latest" }), code);
    assert.equal((code.match(/ml\.dereference\(/g) || []).length, 1, code);
    assert.ok(!/evil\(\)/.test(code.replace(/"(?:[^"\\]|\\.)*"/g, '""')), "any `evil()` survives only INSIDE the string literal");
});

test("the expansion is always a literal — no interpolation reaches the emitted code", () => {
    for (const payload of [
        String.raw`@tool:"x\\"`,
        '@tool:"${process}"',
        String.raw`@tool:"a\nb"`,
    ]) {
        const { code } = expandPointers(`f(${payload})`);
        assert.doesNotThrow(() => acorn.parse(code, { ecmaVersion: "latest" }), code);
        assert.equal((code.match(/ml\.dereference\(/g) || []).length, 1, code);
    }
});

test("a backtick payload cannot introduce a template literal", () => {
    // A template would make the argument executable rather than inert.
    const { code } = expandPointers('@tool:"`${1+1}`"');
    assert.doesNotThrow(() => acorn.parse(code, { ecmaVersion: "latest" }), code);
    assert.ok(!/`/.test(code.replace(/"(?:[^"\\]|\\.)*"/g, '""')), "the backtick stays inside the string");
});
