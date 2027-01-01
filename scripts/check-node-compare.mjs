#!/usr/bin/env node
// check-node-compare.mjs — refuses a test assertion that hands a page element to `assert.equal` and its kin.
//
//   node scripts/check-node-compare.mjs            # check every test file; exits 1 on a hit (tests/same-node.test.mjs runs this)
//   node scripts/check-node-compare.mjs --staged   # only the staged test files, as staged (the pre-commit hook)
//   node scripts/check-node-compare.mjs --json     # every hit, exempt ones included, one JSON object a line
//
// WHY. When `assert.equal(a, b)` fails, Node writes out both values to build its message. An element with a property that
// leads to the window writes out the window too, over a gigabyte for one failing line, and a test cannot easily tell
// which elements those are. Use
// `sameNode(a, b)` and `notSameNode(a, b)` from tests/same-node.mjs: they compare the same way and name each side in
// one short line. A comparison with `null` counts too, since it fails exactly when the element is there.
//
// WHAT COUNTS AS AN ELEMENT is read from the syntax tree, never from the line's text: a DOM lookup or a step from one
// element to another, a variable or a callback's parameter that holds one, and a call of a function (of this file, or
// imported from another test file) that returns one. A value the reader cannot follow is not a hit: src/ is not
// read, so a function there that returns an element is named in `SRC_CALLS`.
//
// EXEMPTIONS are scripts/node-compare-exempt.json: the file, the assertion's exact first line, and why, one entry a line
// (a second copy of the same line needs a second entry). An entry that no longer matches a hit fails the check, so the
// list cannot outlive its lines.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import tsMorph from "@ts-morph/common";

const { ts } = tsMorph;
const ROOT = path.resolve(import.meta.dirname, "..");
/** Where the lines that may stay are listed. */
export const EXEMPT = "scripts/node-compare-exempt.json";
/** The assertions that write out both sides when they fail. */
const COMPARES = new Set(["equal", "strictEqual", "notEqual", "notStrictEqual", "deepEqual", "deepStrictEqual", "notDeepEqual", "notDeepStrictEqual"]);

const NODE_CALLS = new Set(["querySelector", "getElementById", "closest", "createElement", "createElementNS", "createTextNode", "elementFromPoint", "appendChild", "insertBefore", "cloneNode", "getRootNode", "importNode"]);
const LIST_CALLS = new Set(["querySelectorAll", "getElementsByClassName", "getElementsByTagName", "elementsFromPoint"]);
const NODE_PROPS = new Set(["activeElement", "parentElement", "parentNode", "offsetParent", "firstChild", "lastChild", "firstElementChild", "lastElementChild", "nextSibling", "previousSibling", "nextElementSibling", "previousElementSibling", "shadowRoot", "ownerDocument", "documentElement"]);
const LIST_PROPS = new Set(["children", "childNodes"]);
/** Functions of src/ that return a page element, and that tests compare directly. src/ is not read, so they are named. */
const SRC_CALLS = new Set(["representativeFor", "scrollerX"]);
/** Array methods that give one entry of the list, and those that give a list of the same entries. */
const PICKS = new Set(["find", "findLast", "at", "item", "pop", "shift"]);
const KEEPS = new Set(["filter", "slice", "reverse", "toReversed", "sort", "toSorted", "concat"]);
const PER_ENTRY = new Set(["find", "findLast", "filter", "map", "forEach", "some", "every", "flatMap"]);

const files = new Map();
/** The parsed file, read once. */
function parse(file, text) {
    const key = path.resolve(ROOT, file);
    if (text != null || !files.has(key)) {
        const src = text ?? readFileSync(key, "utf8");
        files.set(key, ts.createSourceFile(key, src, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS));
    }
    return files.get(key);
}

const bare = (e) => { while (e && (ts.isParenthesizedExpression(e) || ts.isAwaitExpression(e) || ts.isNonNullExpression(e))) e = e.expression; return e; };
const isFn = (n) => ts.isArrowFunction(n) || ts.isFunctionExpression(n) || ts.isFunctionDeclaration(n) || ts.isMethodDeclaration(n);
const nameText = (n) => n && (ts.isIdentifier(n) || ts.isStringLiteral(n)) ? n.text : null;

/** Every node under `root`, not entering functions nested in it when `flat`. */
function* walk(root, flat = false) {
    const kids = []; ts.forEachChild(root, (c) => { kids.push(c); });
    for (const c of kids) { yield c; if (!(flat && isFn(c))) yield* walk(c, flat); }
}

/** What declares `id` where it is used: its declaration node, looked for outwards through the enclosing scopes. */
function declarationOf(id) {
    for (let scope = id.parent; scope; scope = scope.parent) {
        if (isFn(scope)) for (const p of scope.parameters) { const b = bindingIn(p.name, id.text); if (b) return { param: p, fn: scope, ...b }; }
        if (ts.isForOfStatement(scope) && ts.isVariableDeclarationList(scope.initializer)) {
            const b = bindingIn(scope.initializer.declarations[0].name, id.text);
            if (b) return { each: scope.expression, ...b };
        }
        const list = ts.isSourceFile(scope) || ts.isBlock(scope) || ts.isCaseClause(scope) ? scope.statements : null;
        if (!list) continue;
        for (const s of list) {
            if (ts.isVariableStatement(s)) for (const d of s.declarationList.declarations) { const b = bindingIn(d.name, id.text); if (b) return { decl: d, scope, ...b }; }
            if (ts.isFunctionDeclaration(s) && s.name?.text === id.text) return { fnDecl: s };
            if (ts.isImportDeclaration(s) && s.importClause?.namedBindings && ts.isNamedImports(s.importClause.namedBindings))
                for (const el of s.importClause.namedBindings.elements) if (el.name.text === id.text) return { from: s.moduleSpecifier.text, name: (el.propertyName ?? el.name).text };
        }
    }
    return null;
}

/** Whether a binding declares `name`, and through which keys of the value it is taken. */
function bindingIn(name, want) {
    if (ts.isIdentifier(name)) return name.text === want ? { keys: [] } : null;
    for (const [i, el] of name.elements.entries()) {
        if (!ts.isBindingElement(el)) continue;
        const key = ts.isArrayBindingPattern(name) ? i : nameText(el.propertyName ?? el.name);
        const b = bindingIn(el.name, want);
        if (b) return { keys: [key, ...b.keys] };
    }
    return null;
}

/** A value's kind: "node", "list" (of elements), `{ props }` for an object, `{ fn }` for a function, or null. */
function step(kind, key) {
    if (kind === "list") return typeof key === "number" ? "node" : null;
    if (kind?.items) return typeof key === "number" ? kind.items[key] ?? null : null;
    return kind?.props?.get(key) ?? null;
}
const through = (kind, keys) => keys.reduce(step, kind);

const busy = new Set(), known = new Map();
/** The kind of an expression, or null when the reader cannot tell. */
function kindOf(raw) {
    const e = bare(raw);
    if (!e) return null;
    if (known.has(e)) return known.get(e);
    if (busy.has(e)) return null;   // a function that calls itself
    busy.add(e);
    try { const k = read(e); known.set(e, k); return k; } finally { busy.delete(e); }
}

/** The first kind that is known, for a value that is one of several. */
const either = (...es) => { for (const e of es) { const k = kindOf(e); if (k) return k; } return null; };

function returned(fn) {
    if (!fn.body) return null;
    if (!ts.isBlock(fn.body)) return kindOf(fn.body);
    for (const n of walk(fn.body, true)) if (ts.isReturnStatement(n) && n.expression) { const k = kindOf(n.expression); if (k) return k; }
    return null;
}

function read(e) {
    if (isFn(e)) return { fn: e };
    if (ts.isBinaryExpression(e)) {
        const op = e.operatorToken.kind;
        if (op === ts.SyntaxKind.BarBarToken || op === ts.SyntaxKind.QuestionQuestionToken) return either(e.left, e.right);
        if (op === ts.SyntaxKind.AmpersandAmpersandToken || op === ts.SyntaxKind.EqualsToken || op === ts.SyntaxKind.CommaToken) return kindOf(e.right);
        return null;
    }
    if (ts.isConditionalExpression(e)) return either(e.whenTrue, e.whenFalse);
    if (ts.isArrayLiteralExpression(e)) {
        const spread = e.elements.length === 1 && ts.isSpreadElement(e.elements[0]) ? kindOf(e.elements[0].expression) : null;
        if (spread) return spread === "list" ? "list" : null;
        const items = e.elements.map((x) => ts.isSpreadElement(x) ? null : kindOf(x));
        return items.some(Boolean) ? { items } : null;
    }
    if (ts.isObjectLiteralExpression(e)) {
        const props = new Map();
        for (const p of e.properties) {
            const n = nameText(p.name);
            if (!n) continue;
            const k = ts.isPropertyAssignment(p) ? kindOf(p.initializer) : ts.isShorthandPropertyAssignment(p) ? kindOf(p.name)
                : ts.isMethodDeclaration(p) ? { fn: p } : ts.isGetAccessor(p) ? returned(p) : null;
            if (k) props.set(n, k);
        }
        return props.size ? { props } : null;
    }
    if (ts.isIdentifier(e)) return ofName(e);
    if (ts.isElementAccessExpression(e)) {
        const at = e.argumentExpression, k = kindOf(e.expression);
        return k === "list" ? "node" : ts.isNumericLiteral(at) ? step(k, +at.text) : ts.isStringLiteral(at) ? step(k, at.text) : null;
    }
    if (ts.isPropertyAccessExpression(e)) {
        const own = step(kindOf(e.expression), e.name.text);
        if (own) return own;
        return NODE_PROPS.has(e.name.text) ? "node" : LIST_PROPS.has(e.name.text) ? "list" : null;
    }
    if (ts.isCallExpression(e)) {
        const callee = bare(e.expression);
        const fn = kindOf(callee)?.fn;
        if (fn) return returned(fn);
        if (ts.isIdentifier(callee) && SRC_CALLS.has(callee.text)) return "node";
        if (!ts.isPropertyAccessExpression(callee)) return null;
        const m = callee.name.text;
        if (m === "from" && callee.expression.getText() === "Array") return e.arguments.length === 1 && kindOf(e.arguments[0]) === "list" ? "list" : null;
        if (kindOf(callee.expression) === "list") {
            if (PICKS.has(m)) return "node";
            if (KEEPS.has(m)) return "list";
            if (m === "map" && e.arguments[0]) { const f = kindOf(e.arguments[0])?.fn; return f && returned(f) === "node" ? "list" : null; }
        }
        return NODE_CALLS.has(m) ? "node" : LIST_CALLS.has(m) ? "list" : null;
    }
    return null;
}

function ofName(id) {
    const d = declarationOf(id);
    if (!d) return null;
    if (d.fnDecl) return { fn: d.fnDecl };
    if (d.from) return imported(id.getSourceFile().fileName, d.from, d.name);
    if (d.each) return kindOf(d.each) === "list" ? through("node", d.keys) : null;
    if (d.param) {
        const call = d.fn.parent;
        if (d.param !== d.fn.parameters[0] || !ts.isCallExpression(call) || call.arguments[0] !== d.fn) return null;
        const callee = bare(call.expression);
        return ts.isPropertyAccessExpression(callee) && PER_ENTRY.has(callee.name.text) && kindOf(callee.expression) === "list" ? through("node", d.keys) : null;
    }
    if (d.decl.initializer) { const k = through(kindOf(d.decl.initializer), d.keys); if (k) return k; }
    // Given its value later (`let el; … el = root.querySelector("x")`).
    if (d.decl.parent.flags & ts.NodeFlags.Const || d.keys.length) return null;
    for (const n of walk(d.scope)) if (ts.isBinaryExpression(n) && n.operatorToken.kind === ts.SyntaxKind.EqualsToken && ts.isIdentifier(n.left) && n.left.text === id.text) { const k = kindOf(n.right); if (k) return k; }
    return null;
}

/** The kind of what another test file exports as `name`. */
function imported(from, spec, name) {
    if (!spec.startsWith(".")) return null;
    const file = path.resolve(path.dirname(from), spec);
    if (!/\/tests\//.test(file) || !/\.m?js$/.test(file) || !existsSync(file)) return null;
    for (const s of parse(file).statements) {
        if (ts.isFunctionDeclaration(s) && s.name?.text === name) return { fn: s };
        if (ts.isVariableStatement(s)) for (const d of s.declarationList.declarations) if (nameText(d.name) === name) return kindOf(d.initializer);
    }
    return null;
}

/** Whether a value of this kind leads to a page element when it is written out. */
const leads = (k) => k === "node" || k === "list" || !!k?.items || !!(k?.props && [...k.props.values()].some(leads));

/** Whether an expression is written as a plain object, or a list of them: what it is compared with is data of the same
 *  shape (a layout tree has `children` too), never a page element. */
const plain = (e) => { const x = bare(e); return ts.isObjectLiteralExpression(x) || (ts.isArrayLiteralExpression(x) && x.elements.some(plain)); };

/**
 * Every assertion of a test file that would write out a page element when it fails.
 * @param {string} file the file, from the repository's root
 * @param {string} [text] its text, when it is not what is on disk
 * @returns {{ file: string, line: number, text: string, method: string, pos: number }[]}
 */
export function nodeCompares(file, text) {
    const sf = parse(file, text), out = [];
    for (const n of walk(sf)) {
        if (!ts.isCallExpression(n) || !ts.isPropertyAccessExpression(n.expression) || n.expression.expression.getText() !== "assert") continue;
        const method = n.expression.name.text;
        const sides = n.arguments.slice(0, 2);
        if (!COMPARES.has(method) || sides.some(plain) || !sides.some((a) => leads(kindOf(a)))) continue;
        // Lines are counted by "\n" alone, as an editor does; the parser also counts U+2028, which a test may hold.
        const pos = n.getStart(), start = sf.text.lastIndexOf("\n", pos) + 1, end = sf.text.indexOf("\n", pos);
        out.push({ file, line: sf.text.slice(0, start).split("\n").length, text: sf.text.slice(start, end < 0 ? undefined : end).trim(), method, pos });
    }
    return out;
}

/**
 * Sets the hits beside the list of lines that may stay.
 * @param {{ file: string, text: string }[]} hits what the files hold
 * @param {{ file: string, text: string, why: string }[]} exempt the list
 * @param {Set<string>} [read] the files that were read, when not all were: an entry for another file is not judged.
 *   Without it every entry is, one for a file that is gone included
 * @returns {{ bad: object[], stale: object[] }} the hits no entry names, and the entries that name no hit
 */
export function judge(hits, exempt, read) {
    // One entry lets one line stay: a second copy of an exempt line needs an entry of its own.
    const key = (h) => `${h.file}\n${h.text}`, left = new Map();
    for (const x of exempt) left.set(key(x), [...(left.get(key(x)) ?? []), x]);
    const bad = hits.filter((h) => !left.get(key(h))?.pop());
    return { bad, stale: [...left.values()].flat().filter((x) => !read || read.has(x.file)) };
}

const git = (...a) => execFileSync("git", a, { cwd: ROOT, encoding: "utf8", maxBuffer: 1 << 28 });

if (process.argv[1] && path.resolve(process.argv[1]) === import.meta.filename) {
    const staged = process.argv.includes("--staged");
    const names = (staged ? git("diff", "--cached", "--name-only", "--diff-filter=ACMR") : git("ls-files", "tests")).split("\n").filter((f) => /^tests\/.*\.m?js$/.test(f));
    const hits = names.flatMap((f) => nodeCompares(f, staged ? git("show", `:${f}`) : undefined));
    if (process.argv.includes("--json")) { for (const h of hits) console.log(JSON.stringify(h)); process.exit(0); }
    const exempt = JSON.parse(staged ? git("show", `:${EXEMPT}`) : readFileSync(path.join(ROOT, EXEMPT), "utf8"));
    const { bad, stale } = judge(hits, exempt, staged ? new Set(names) : undefined);
    for (const h of bad) console.error(`${h.file}:${h.line}: assert.${h.method} is given a page element: use sameNode or notSameNode (tests/same-node.mjs)\n    ${h.text.slice(0, 160)}`);
    for (const x of stale) console.error(`${EXEMPT}: no such line in ${x.file} any more (or no such file), so take the entry out:\n    ${x.text.slice(0, 160)}`);
    if (bad.length || stale.length) process.exit(1);
}
