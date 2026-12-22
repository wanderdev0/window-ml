// extract.mjs — every function in the sources, with what the semantic-clone pass needs to know about it: its text,
// its normalised token forms, the names it calls, the interfaces its class implements, and the tests that reach it.
//
// One JSON object per line, written to `<out>/functions.jsonl`. `tests` names test files that import the function's
// module AND mention its name (a direct test); `fileTests` names those that only import the module. A test reaching a
// function through another module is not seen, so "untested" means "no direct test", never "never runs in a test".
//
// Usage: node scripts/semantic-clones/extract.mjs [--min-tokens 40] [--out tmp/semantic-clones] [roots… (src)]

import tsMorphCommon from "@ts-morph/common";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

/** @type {typeof import("@ts-morph/common").ts} */
const ts = tsMorphCommon.ts;
const SK = ts.SyntaxKind;

const args = process.argv.slice(2);
const opt = (name, dflt) => { const i = args.indexOf(name); if (i < 0) return dflt; const v = args[i + 1]; args.splice(i, 2); return v; };
const MIN = Number(opt("--min-tokens", 40));
const OUT = opt("--out", "tmp/semantic-clones");
const roots = args.length ? args : ["src"];

const tracked = (paths) => execFileSync("git", ["ls-files", "-z", "--", ...paths], { encoding: "utf8", maxBuffer: 1 << 28 }).split("\0").filter(Boolean);
const files = tracked(roots).filter((f) => /\.(ts|tsx|js|mjs)$/.test(f) && !/\.gen\.ts$|\.d\.ts$/.test(f));

// --- which test files import which source module ---

/** Source module (path without extension) → test files that import it, by any relative or `src/` path. */
const importers = new Map();
for (const t of tracked(["tests"]).filter((f) => /\.(m?js|ts)$/.test(f))) {
    const text = fs.readFileSync(t, "utf8");
    for (const m of text.matchAll(/["'`]((?:\.\.?\/)+[^"'`\s]+|src\/[^"'`\s]+)["'`]/g)) {
        const spec = m[1];
        const abs = spec.startsWith("src/") ? spec : path.normalize(path.join(path.dirname(t), spec));
        if (!abs.startsWith("src/")) continue;
        const key = abs.replace(/\.(m?js|tsx?)$/, "");
        let s = importers.get(key); if (!s) importers.set(key, s = new Set()); s.add(t);
    }
}
const testText = new Map();
const mentions = (t, name) => {
    let text = testText.get(t); if (text === undefined) testText.set(t, text = fs.readFileSync(t, "utf8"));
    return new RegExp(`\\b${name.replace(/[$]/g, "\\$")}\\b`).test(text);
};

// --- functions ---

const FN = new Set([SK.FunctionDeclaration, SK.FunctionExpression, SK.ArrowFunction, SK.MethodDeclaration, SK.Constructor, SK.GetAccessor, SK.SetAccessor]);
const form = (n) => {
    switch (n.kind) {
        case SK.Identifier: case SK.PrivateIdentifier: return "I";
        case SK.StringLiteral: case SK.NoSubstitutionTemplateLiteral: return "S";
        case SK.NumericLiteral: case SK.BigIntLiteral: return "N";
        case SK.JsxText: return "X";
        default: return "K" + n.kind;
    }
};
/** The name a reader would use for a function: its own, or the variable or property it is assigned to. */
const nameOf = (node) => {
    if (node.name && (ts.isIdentifier(node.name) || ts.isPrivateIdentifier(node.name))) return node.name.text;
    if (node.name) return node.name.getText();
    const p = node.parent;
    if (p && ts.isVariableDeclaration(p) && ts.isIdentifier(p.name)) return p.name.text;
    if (p && (ts.isPropertyAssignment(p) || ts.isPropertyDeclaration(p)) && p.name) return p.name.getText();
    if (ts.isConstructorDeclaration(node)) return "constructor";
    return "";
};
/** The enclosing class's name and the interfaces it implements, for a method. */
const classOf = (node) => {
    const c = node.parent;
    if (!c || !ts.isClassLike(c) || !FN.has(node.kind)) return null;
    const impl = (c.heritageClauses ?? []).filter((h) => h.token === SK.ImplementsKeyword).flatMap((h) => h.types.map((t) => t.expression.getText()));
    return { name: c.name?.text ?? "", implements: impl };
};

let id = 0;
fs.mkdirSync(OUT, { recursive: true });
const ws = fs.createWriteStream(path.join(OUT, "functions.jsonl"));
for (const file of files) {
    const text = fs.readFileSync(file, "utf8");
    const kind = file.endsWith(".tsx") ? ts.ScriptKind.TSX : file.endsWith(".ts") ? ts.ScriptKind.TS : ts.ScriptKind.JS;
    const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, kind);
    const modTests = [...(importers.get(file.replace(/\.(m?js|tsx?)$/, "")) ?? [])].sort();
    const leaves = (n, acc) => {
        if (n.kind >= SK.FirstJSDocNode && n.kind <= SK.LastJSDocNode) return acc;
        if (n.kind === SK.JsxText && n.containsOnlyTriviaWhiteSpaces) return acc;
        const k = n.getChildren(sf);
        if (!k.length) { if (n.end > n.getStart(sf)) acc.push(form(n)); return acc; }
        for (const c of k) leaves(c, acc);
        return acc;
    };
    const visit = (node) => {
        if (FN.has(node.kind)) {
            const toks = leaves(node, []);
            if (toks.length >= MIN) {
                const calls = new Set();
                const walk = (n) => {
                    if (ts.isCallExpression(n) || ts.isNewExpression(n)) {
                        const e = n.expression;
                        if (ts.isIdentifier(e)) calls.add(e.text);
                        else if (ts.isPropertyAccessExpression(e)) calls.add(e.name.text);
                    }
                    if (ts.isJsxOpeningElement(n) || ts.isJsxSelfClosingElement(n)) calls.add(n.tagName.getText());
                    ts.forEachChild(n, walk);
                };
                ts.forEachChild(node, walk);
                const name = nameOf(node);
                const s = node.getStart(sf);
                ws.write(JSON.stringify({
                    id: id++, file, name,
                    from: sf.getLineAndCharacterOfPosition(s).line + 1, to: sf.getLineAndCharacterOfPosition(node.end).line + 1,
                    start: s, end: node.end, tokens: toks.length,
                    cls: classOf(node), calls: [...calls].sort(),
                    tests: name ? modTests.filter((t) => mentions(t, name)) : [],
                    fileTests: modTests,
                    text: text.slice(s, node.end), forms: toks.join(" "),
                }) + "\n");
            }
        }
        ts.forEachChild(node, visit);
    };
    visit(sf);
}
ws.end(() => console.error(`${id} functions of ≥${MIN} tokens from ${files.length} files → ${path.join(OUT, "functions.jsonl")}`));
