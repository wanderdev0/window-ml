// ml-names-python.test.mjs — every name of the `ml` surface shared by JavaScript and Python code can be written in both: read from the contract's types, so a new member is walked without an edit here.
//
// `ml.tasks.await` would be a syntax error in Python, and one name serves both languages (docs/spec/ONE_EXECUTOR.md).

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { Project, ts } from "../scripts/refactor/project.mjs";

const ROOT = path.resolve(import.meta.dirname, "..");
const PYODIDE_DIR = path.join(ROOT, "dist", "pyodide");
const skip = fs.existsSync(path.join(PYODIDE_DIR, "pyodide.mjs")) ? false : "no dist/pyodide — run `npm run fetch-pyodide` to enable";

/** The shared surface: each is a member of MlApi. */
const SHARED = ["current", "fetch", "sh", "fs", "tasks", "vars"];

const HARD = ["False", "None", "True", "and", "as", "assert", "async", "await", "break", "class", "continue", "def", "del", "elif", "else", "except", "finally", "for", "from", "global", "if", "import", "in", "is", "lambda", "nonlocal", "not", "or", "pass", "raise", "return", "try", "while", "with", "yield"];
const SOFT = ["_", "case", "match", "type"];

/** Why Python code cannot use a name as an attribute and a keyword argument, or null. */
const wrong = (name) => !/^[A-Za-z_][A-Za-z0-9_]*$/.test(name) ? "not an identifier" : HARD.includes(name) ? "a keyword" : SOFT.includes(name) ? "a soft keyword" : null;

/** Every name under the shared members, by path: `(x)` is an argument's own key, `()` a field of what a call answers. */
function names() {
    const program = new Project(ROOT, "tsconfig.json", (f) => f.startsWith("src/")).program(), checker = program.getTypeChecker();
    const sf = program.getSourceFile(path.join(ROOT, "src/contract.ts"));
    const api = checker.getDeclaredTypeOfSymbol(checker.getExportsOfModule(checker.getSymbolAtLocation(sf)).find((s) => s.name === "MlApi"));
    const out = new Map(), seen = new Set();
    const typeOf = (s) => checker.getTypeOfSymbolAtLocation(s, sf);
    const walk = (type, at) => {
        if (type.isUnionOrIntersection()) { for (const t of type.types) walk(t, at); return; }
        if (seen.has(type)) return;
        seen.add(type);
        if (checker.isArrayType(type) || checker.isTupleType(type)) { for (const t of checker.getTypeArguments(type)) walk(t, `${at}[]`); return; }
        for (const sig of type.getCallSignatures()) {
            for (const p of sig.getParameters()) walk(typeOf(p), `${at}(${p.name})`);
            walk(sig.getReturnType(), `${at}()`);
        }
        if (type.symbol?.name === "Promise") { for (const t of checker.getTypeArguments(type)) walk(t, at); return; }
        if (!(type.flags & ts.TypeFlags.Object)) return;
        for (const p of type.getProperties()) {
            // Ours only: not what a string or an array has from the language's own library.
            if (!p.declarations?.[0]?.getSourceFile().fileName.startsWith(path.join(ROOT, "src") + path.sep)) continue;
            out.set(`${at}.${p.name}`, p.name);
            walk(typeOf(p), `${at}.${p.name}`);
        }
    };
    for (const m of SHARED) {
        const s = api.getProperty(m);
        assert.ok(s, `MlApi has no member ${m}`);
        out.set(`ml.${m}`, m);
        walk(typeOf(s), `ml.${m}`);
    }
    return out;
}

// --- the names of the shared surface, in Python ---

test("every member and every option key of the shared surface is a Python name, no keyword and no soft keyword", () => {
    const all = names();
    // The walk reached each kind of name it is for, so an empty walk is no pass.
    for (const p of ["ml.current.meta[].id", "ml.fetch(opts).format", "ml.sh.run(opts).timeoutMs", "ml.fs.readFile(options).encoding", "ml.tasks.wait(opts).timeoutMs", "ml.tasks.tail(opts).lines"]) assert.ok(all.has(p), `the walk did not reach ${p}`);
    const answers = [...all].filter(([p]) => p.includes("()")), rest = [...all].filter(([p]) => !p.includes("()"));
    assert.deepEqual(rest.filter(([, n]) => wrong(n)).map(([p, n]) => `${p}: ${wrong(n)}`), []);
    // A field of an answer is read, never passed by name, so these three stand, each for its own reason.
    assert.deepEqual(answers.filter(([, n]) => wrong(n)).map(([p, n]) => `${p}: ${wrong(n)}`), [
        "ml.fetch().type: a soft keyword",                    // parses as an attribute, and is read as r["type"]
        "ml.fetch().typeByExtension.type: a soft keyword",    // parses as an attribute, and is read as r["type"]
        "ml.sh.read().bytes.$bytes: not an identifier",       // the wire's tag: Python code gets `bytes` and never sees it
    ]);
});

test("the check tells a reserved name from a usable one", () => {
    assert.deepEqual(["await", "match", "type", "$bytes", "wait", "timeoutMs"].map(wrong), ["a keyword", "a soft keyword", "a soft keyword", "not an identifier", null, null]);
});

test("the two keyword lists are the shipped Python's own", { skip }, async () => {
    const { loadPyodide } = await import(pathToFileURL(path.join(PYODIDE_DIR, "pyodide.mjs")).href);
    const py = await loadPyodide({ indexURL: PYODIDE_DIR + path.sep });
    const real = JSON.parse(py.runPython("import json, keyword\njson.dumps([sorted(keyword.kwlist), sorted(keyword.softkwlist)])"));
    assert.deepEqual([[...HARD].sort(), [...SOFT].sort()], real);
});
