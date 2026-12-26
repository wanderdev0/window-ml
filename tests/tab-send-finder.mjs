// tab-send-finder.mjs — finds every send to a tab by its id in the sources, through the compiler (tab-send-sites.test.mjs).

import fs from "node:fs";
import path from "node:path";
import { ts } from "../scripts/refactor/project.mjs";   // the 6.x compiler the refactor tools use: 7.x has no JS API

/** The chrome methods that send to a tab, by namespace. */
export const SENDS = {
    tabs: ["sendMessage", "sendRequest", "connect", "executeScript", "insertCSS", "removeCSS"],
    scripting: ["executeScript", "insertCSS", "removeCSS"],
    userScripts: ["execute"],
    debugger: ["sendCommand", "attach"],
};
/** The kinds of a send: what each reaches. */
export const KIND = {
    message: "message to the content script",
    connect: "port to the content script",
    code: "run code in the page",
    command: "debugger command",
    attach: "debugger attach",
    side: "to the side panel",
    devtools: "to the DevTools panel",
    port: "over a port kept for the tab",
    several: "to more than one of these",
};
const API_KIND = {
    "tabs.sendMessage": "message", "tabs.sendRequest": "message", "tabs.connect": "connect",
    "tabs.executeScript": "code", "tabs.insertCSS": "code", "tabs.removeCSS": "code",
    "scripting.executeScript": "code", "scripting.insertCSS": "code", "scripting.removeCSS": "code", "userScripts.execute": "code",
    "debugger.sendCommand": "command", "debugger.attach": "attach",
};
/** The port maps whose far end is known by name; another one's kind is `port`. */
const PORT_KIND = { panelPorts: "side", devtoolsPorts: "devtools" };
/** The names a parameter that is a tab id, or holds one, goes by here. */
const TAB_PARAM = /tabid|^tid$|^tab$|^t$|^o$|^to$|^from$|target|\bctx\b/i;
const HOSTS = new Set(["globalThis", "self", "window"]);

/** Every source file under `dir`, as `{ "src/…": text }`. */
export function sourcesUnder(root, dir = "src") {
    const out = {};
    for (const e of fs.readdirSync(path.join(root, dir), { withFileTypes: true })) {
        const rel = `${dir}/${e.name}`;
        if (e.isDirectory()) Object.assign(out, sourcesUnder(root, rel));
        else if (/\.(tsx?|m?js)$/.test(e.name)) out[rel] = fs.readFileSync(path.join(root, rel), "utf8");
    }
    return out;
}

/** A program over in-memory sources, without the libs: names resolve between these files, and `chrome` is left undeclared. */
function programOf(sources) {
    const options = { noLib: true, types: [], target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ES2022, moduleResolution: ts.ModuleResolutionKind.Bundler, jsx: ts.JsxEmit.Preserve, allowImportingTsExtensions: true, allowJs: true, noEmit: true };
    const files = new Map(Object.entries(sources).map(([f, text]) => [`/x/${f}`, ts.createSourceFile(`/x/${f}`, text, ts.ScriptTarget.ES2022, true)]));
    const dirs = new Set([...files.keys()].flatMap((f) => f.split("/").slice(0, -1).map((_, i, a) => a.slice(0, i + 1).join("/") || "/")));
    const host = {
        getSourceFile: (f) => files.get(f),
        fileExists: (f) => files.has(f),
        readFile: (f) => files.get(f)?.text,
        directoryExists: (d) => dirs.has(d),
        getDirectories: () => [],
        getCurrentDirectory: () => "/x",
        getCanonicalFileName: (f) => f,
        useCaseSensitiveFileNames: () => true,
        getNewLine: () => "\n",
        getDefaultLibFileName: () => "lib.d.ts",
        writeFile: () => {},
    };
    const program = ts.createProgram([...files.keys()], options, host);
    return { checker: program.getTypeChecker(), files: [...files.values()] };
}

const isCast = (e) => ts.isParenthesizedExpression(e) || ts.isAsExpression(e) || ts.isSatisfiesExpression(e) || ts.isNonNullExpression(e) || ts.isTypeAssertionExpression(e);
/** The expression under parentheses, casts and `!`. */
function bare(e) { while (isCast(e)) e = e.expression; return e; }
/** The outermost parentheses, casts and `!` around an expression. */
function wrapped(e) { while (e.parent && isCast(e.parent)) e = e.parent; return e; }
/** Whether the value is only looked at: `typeof`, `!x`, a condition, a comparison, the left of `&&`. */
function onlyTested(e) {
    const p = e.parent;
    if (ts.isTypeOfExpression(p)) return true;
    if (ts.isPrefixUnaryExpression(p)) return p.operator === ts.SyntaxKind.ExclamationToken;
    if (ts.isIfStatement(p) || ts.isWhileStatement(p)) return p.expression === e;
    if (ts.isConditionalExpression(p)) return p.condition === e;
    if (ts.isBinaryExpression(p)) {
        const k = p.operatorToken.kind;
        if ([ts.SyntaxKind.EqualsEqualsEqualsToken, ts.SyntaxKind.ExclamationEqualsEqualsToken, ts.SyntaxKind.EqualsEqualsToken, ts.SyntaxKind.ExclamationEqualsToken].includes(k)) return true;
        if (k === ts.SyntaxKind.AmpersandAmpersandToken) return p.left === e || onlyTested(wrapped(p));
        if (k === ts.SyntaxKind.BarBarToken) return onlyTested(wrapped(p));
    }
    return false;
}

const isFn = (n) => ts.isFunctionDeclaration(n) || ts.isFunctionExpression(n) || ts.isArrowFunction(n) || ts.isMethodDeclaration(n) || ts.isConstructorDeclaration(n) || ts.isGetAccessorDeclaration(n) || ts.isSetAccessorDeclaration(n);
/** A function's own name: its declaration's, or that of the constant or property it is the value of. */
function nameOf(fn) {
    if (fn.name) return fn.name.getText();
    const top = wrapped(fn), p = top.parent;
    if ((ts.isVariableDeclaration(p) || ts.isPropertyAssignment(p) || ts.isPropertyDeclaration(p)) && p.initializer === top) return p.name.getText();
    return null;
}
/** The named functions around a node, outermost first: `outer>inner`, or `(top)`. */
function enclosing(node) {
    const names = [];
    for (let n = node.parent; n; n = n.parent) if (isFn(n)) { const name = nameOf(n); if (name) names.unshift(name); }
    return names.join(">") || "(top)";
}
const inside = (node, fn) => { for (let n = node.parent; n; n = n.parent) if (n === fn) return true; return false; };

/** Where a send's options or target literal narrows it within the tab: undefined when it names the tab alone. */
function narrowing(api, call) {
    const read = (e) => {
        if (!e) return undefined;
        const x = bare(e);
        if (ts.isConditionalExpression(x)) return [...new Set([read(x.whenTrue) ?? "the tab", read(x.whenFalse) ?? "the tab"])].join(" or ");
        if (!ts.isObjectLiteralExpression(x)) return "as a variable says";
        const at = [];
        for (const p of x.properties) {
            const key = p.name?.getText();
            if (ts.isSpreadAssignment(p)) at.push("as a variable says");
            else if (key === "documentId" || key === "documentIds") at.push("one document");
            else if (key === "frameId") at.push(ts.isPropertyAssignment(p) && p.initializer.getText() === "0" ? "top frame" : "one frame");
            else if (key === "frameIds") at.push("named frames");
            else if (key === "allFrames") at.push("every frame");
        }
        return at.length ? [...new Set(at)].join(" and ") : undefined;
    };
    if (api === "tabs.sendMessage") return read(call.arguments[2]);
    if (api === "tabs.connect") return read(call.arguments[1]);
    if (api.startsWith("debugger.")) return undefined;
    const details = call.arguments[0] && bare(call.arguments[0]);
    if (!details || !ts.isObjectLiteralExpression(details)) return "as a variable says";
    const target = details.properties.find((p) => p.name?.getText() === "target");
    return target && read(ts.isPropertyAssignment(target) ? target.initializer : target.name);
}

/**
 * Every send by tab id in `sources` (`{ file: text }`), as `{ file, in, send, kind, at?, handed? }`:
 * each call of a method of `SENDS`; each message posted to a port kept by tab id; each call of a WRAPPER, which is a
 * function with a parameter that names the tab of a send inside it (or of a wrapper called inside it); and each
 * wrapper handed on as a value. `unknown` lists the uses of the watched chrome namespaces that cannot be followed.
 */
export function findSends(sources) {
    const { checker, files } = programOf(sources);
    const rel = (node) => node.getSourceFile().fileName.slice("/x/".length);
    const unknown = [];
    const say = (node, what) => unknown.push(`${rel(node)} ${enclosing(node)}: ${what}: ${node.getText().replace(/\s+/g, " ").slice(0, 80)}`);
    /** Every node that is not a type, an import or an export. */
    function walk(node, visit) {
        if (ts.isTypeNode(node) && !ts.isExpressionWithTypeArguments(node)) return;
        if (ts.isInterfaceDeclaration(node) || ts.isTypeAliasDeclaration(node) || ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) return;
        visit(node);
        ts.forEachChild(node, (c) => walk(c, visit));
    }
    const symbolAt = (n) => {
        let s = ts.isShorthandPropertyAssignment(n.parent) && n.parent.name === n ? checker.getShorthandAssignmentValueSymbol(n.parent) : checker.getSymbolAtLocation(n);
        if (s && s.flags & ts.SymbolFlags.Alias) s = checker.getAliasedSymbol(s);
        return s;
    };
    const constInit = (decl) => decl && ts.isVariableDeclaration(decl) && ts.isIdentifier(decl.name) && decl.parent.flags & ts.NodeFlags.Const ? decl.initializer : undefined;

    /** Whether an identifier is a name being declared or a key, not a use of a value. */
    const declares = (n) => n.parent.name === n && (ts.isFunctionDeclaration(n.parent) || ts.isFunctionExpression(n.parent) || ts.isMethodDeclaration(n.parent)
        || ts.isMethodSignature(n.parent) || ts.isPropertySignature(n.parent) || ts.isPropertyDeclaration(n.parent) || ts.isVariableDeclaration(n.parent) || ts.isPropertyAssignment(n.parent));

    // --- the chrome sends ---
    /** Whether an expression is the global object: its name, or a constant holding it. */
    function isHost(e, done = new Set()) {
        const x = bare(e);
        if (!ts.isIdentifier(x)) return false;
        const decl = symbolAt(x)?.valueDeclaration, init = constInit(decl);
        if (!init) return HOSTS.has(x.text);
        return !done.has(decl) && isHost(init, done.add(decl));
    }
    /** The chrome path an expression reads (`["tabs", "sendMessage"]`, `[]` for chrome itself), or null. */
    const seen = new Set();
    function pathOf(expr) {
        const e = bare(expr);
        if (ts.isIdentifier(e)) {
            const decl = symbolAt(e)?.valueDeclaration;
            const init = constInit(decl);
            // A `chrome` that is not a constant here (the browser's, a `declare`, a parameter) is taken as the browser's.
            if (e.text === "chrome" && !init) return [];
            if (!init || seen.has(decl)) return null;
            seen.add(decl);
            const p = pathOf(init);
            seen.delete(decl);
            return p;
        }
        if (ts.isPropertyAccessExpression(e) || ts.isElementAccessExpression(e)) {
            const key = ts.isPropertyAccessExpression(e) ? e.name.text : ts.isStringLiteralLike(e.argumentExpression) ? e.argumentExpression.text : null;
            if (isHost(e.expression)) return key === "chrome" ? [] : null;
            const p = pathOf(e.expression);
            return p && [...p, key ?? "[?]"];
        }
        return null;
    }
    const watched = (p) => p.length === 0 || p[0] === "[?]" || (p[0] in SENDS && (p.length === 1 || p[1] === "[?]" || SENDS[p[0]].includes(p[1])));

    const sends = [];   // { node (the call), send, kind, at, tab (the expression that names the tab) }
    function chromeUse(node) {
        if (ts.isBindingElement(node) && (node.propertyName ?? node.name).getText().replace(/["']/g, "") === "chrome" && ts.isVariableDeclaration(node.parent.parent)) {
            return say(node.parent.parent, "chrome taken out of an object by destructuring");
        }
        const isRead = ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)
            || (ts.isIdentifier(node) && !(ts.isPropertyAccessExpression(node.parent) && node.parent.name === node) && !declares(node));
        if (!isRead) return;
        const p = pathOf(node);
        if (!p) return;
        const top = wrapped(node), parent = top.parent;
        // Written over, not read.
        if (ts.isBinaryExpression(parent) && parent.left === top && parent.operatorToken.kind >= ts.SyntaxKind.FirstAssignment && parent.operatorToken.kind <= ts.SyntaxKind.LastAssignment) return;
        if ((ts.isPropertyAccessExpression(parent) || ts.isElementAccessExpression(parent)) && parent.expression === top) {
            if (p.length >= 2 && watched(p)) say(parent, "a send method used other than by calling it");
            return;   // the longer path is looked at
        }
        if (!watched(p)) return;
        if (p.includes("[?]")) return say(node, "a chrome member named by a value");
        if (p.length >= 2 && ts.isCallExpression(parent) && parent.expression === top) {
            const api = `${p[0]}.${p[1]}`;
            sends.push({ node: parent, send: `chrome.${api}`, kind: API_KIND[api], at: narrowing(api, parent), tab: parent.arguments[0] });
            return;
        }
        if (onlyTested(top)) return;
        // A constant holding chrome or a namespace is followed to its uses. One holding a method is not.
        if (p.length < 2 && constInit(parent) === top) return;
        say(node, p.length < 2 ? "a chrome namespace used as a value" : "a send method used as a value");
    }
    for (const sf of files) walk(sf, chromeUse);

    // --- ports kept by tab id: a message posted to one is a send by tab id too ---
    /** The name of a constant or field that is a `new Map<number, …Port…>`, or null. */
    const portMap = (d) => d && (ts.isVariableDeclaration(d) || ts.isPropertyDeclaration(d)) && d.initializer && ts.isNewExpression(d.initializer)
        && d.initializer.expression.getText() === "Map" && d.initializer.typeArguments?.[0]?.kind === ts.SyntaxKind.NumberKeyword
        && /\bPort\b/.test(d.initializer.typeArguments[1]?.getText() ?? "") ? d.name.getText() : null;
    /** The fields a file's own types declare as holding ports: a value whose type needs the libs resolves to no field. */
    const fieldCache = new Map();
    function portFields(sf) {
        if (!fieldCache.has(sf)) {
            const names = new Set(), visit = (n) => { if (ts.isPropertySignature(n) && /\bPort\b/.test(n.type?.getText() ?? "")) names.add(n.name.getText()); ts.forEachChild(n, visit); };
            visit(sf);
            fieldCache.set(sf, names);
        }
        return fieldCache.get(sf);
    }
    /** Where a port came from: `{ name, tab }` for one of `M.get(tab)` or of a field of ports, or null. */
    function portOf(expr, done = new Set()) {
        const e = bare(expr);
        if (ts.isCallExpression(e) && ts.isPropertyAccessExpression(e.expression) && e.expression.name.text === "get") {
            const name = portMap(symbolAt(e.expression.expression)?.valueDeclaration);
            return name ? { name, tab: e.arguments[0] } : null;
        }
        if (ts.isPropertyAccessExpression(e)) return portFields(e.getSourceFile()).has(e.name.text) ? { name: e.name.text, tab: e } : null;
        if (!ts.isIdentifier(e)) return null;
        const d = symbolAt(e)?.valueDeclaration;
        if (!d || done.has(d) || !ts.isVariableDeclaration(d)) return null;
        done.add(d);
        const list = d.parent.parent;
        if (ts.isForOfStatement(list) && list.initializer === d.parent) return portOf(list.expression, done);
        return d.initializer ? portOf(d.initializer, done) : null;
    }
    for (const sf of files) walk(sf, (node) => {
        if (!ts.isCallExpression(node) || !ts.isPropertyAccessExpression(node.expression) || node.expression.name.text !== "postMessage") return;
        const port = portOf(node.expression.expression);
        if (port) sends.push({ node, send: `port of ${port.name}`, kind: PORT_KIND[port.name] ?? "port", tab: port.tab });
    });

    // --- wrappers ---
    const wrappers = new Set();
    /** The parameters (of any enclosing function) an expression's value comes from, through constants and loops. */
    function paramsIn(expr) {
        const out = [], done = new Set();
        const visit = (n) => {
            if (ts.isTypeNode(n) || isFn(n)) return;
            if (ts.isIdentifier(n) && !(ts.isPropertyAccessExpression(n.parent) && n.parent.name === n) && !(ts.isPropertyAssignment(n.parent) && n.parent.name === n)) {
                let decl = symbolAt(n)?.valueDeclaration;
                while (decl && ts.isBindingElement(decl)) decl = decl.parent.parent;
                if (decl && ts.isParameter(decl)) out.push(decl);
                else if (decl && ts.isVariableDeclaration(decl) && !done.has(decl)) {
                    done.add(decl);
                    const list = decl.parent.parent, from = ts.isForOfStatement(list) ? list.expression : constInit(decl);
                    if (from) visit(from);
                }
            }
            ts.forEachChild(n, visit);
        };
        if (expr) visit(expr);
        return out;
    }
    /** Record the functions whose tab parameter an expression comes from, and which of their parameters it is. */
    const tabParams = new Map();   // function -> Set of parameter indexes
    function mark(expr) {
        let grew = false;
        for (const param of paramsIn(expr)) {
            const fn = param.parent, i = fn.parameters.indexOf(param);
            if (!TAB_PARAM.test(param.name.getText()) || !nameOf(fn)) continue;
            const set = tabParams.get(fn) ?? new Set();
            if (!set.has(i)) { set.add(i); tabParams.set(fn, set); wrappers.add(fn); grew = true; }
        }
        return grew;
    }
    for (const s of sends) mark(s.tab);
    /** The wrappers that are members of an object literal, by the member of the type the literal is read as. */
    const members = new Map();
    function noteMembers() {
        for (const fn of wrappers) {
            const own = ts.isMethodDeclaration(fn) ? fn : wrapped(fn).parent;
            if (!(ts.isPropertyAssignment(own) || ts.isMethodDeclaration(own)) || !ts.isObjectLiteralExpression(own.parent)) continue;
            const member = checker.getContextualType(own.parent)?.getProperty(own.name.getText());
            for (const d of member?.declarations ?? []) if (d !== own) members.set(d, fn);
        }
    }
    /** The wrapper an identifier or member name stands for, or null. */
    function wrapperAt(name) {
        for (const d of symbolAt(name)?.declarations ?? []) {
            if (wrappers.has(d)) return d;
            if (members.has(d)) return members.get(d);
            const init = (ts.isVariableDeclaration(d) || ts.isPropertyAssignment(d) || ts.isPropertyDeclaration(d)) && d.initializer && bare(d.initializer);
            if (init && wrappers.has(init)) return init;
        }
        return null;
    }
    const calls = new Map();    // call -> wrapper
    const handed = new Map();   // identifier -> wrapper
    for (let grew = true; grew;) {
        grew = false;
        noteMembers();
        for (const sf of files) walk(sf, (node) => {
            if (!ts.isIdentifier(node) || declares(node)) return;
            const fn = wrapperAt(node);
            if (!fn) return;
            const member = ts.isPropertyAccessExpression(node.parent) && node.parent.name === node;
            const top = wrapped(member ? node.parent : node), p = top.parent;
            if (ts.isCallExpression(p) && p.expression === top) {
                calls.set(p, fn);
                for (const i of tabParams.get(fn)) if (mark(p.arguments[i])) grew = true;
            } else if (!onlyTested(top)) handed.set(node, fn);
        });
    }

    // --- each wrapper's kind: what the sends and wrapper calls inside it reach ---
    const kinds = new Map([...wrappers].map((fn) => [fn, new Set(sends.filter((s) => inside(s.node, fn)).map((s) => s.kind))]));
    for (let grew = true; grew;) {
        grew = false;
        for (const [call, callee] of calls) for (const [fn, set] of kinds) {
            if (!inside(call, fn)) continue;
            for (const k of kinds.get(callee)) if (!set.has(k)) { set.add(k); grew = true; }
        }
    }
    const kindOf = (fn) => KIND[kinds.get(fn).size === 1 ? [...kinds.get(fn)][0] : "several"];

    const sites = [];
    const site = (node, send, kind, extra) => sites.push({ file: rel(node), in: enclosing(node), send, kind, ...extra });
    for (const s of sends) site(s.node, s.send, KIND[s.kind], s.at ? { at: s.at } : {});
    for (const [call, fn] of calls) site(call, nameOf(fn), kindOf(fn));
    for (const [node, fn] of handed) site(node, nameOf(fn), kindOf(fn), { handed: true });
    return { sites, unknown, wrappers: [...wrappers].map((fn) => `${rel(fn)} ${nameOf(fn)}`).sort() };
}

/** The sites as one row for each distinct one, with how many, in a fixed order: the form the declared list is written in. */
export function rows(sites) {
    const by = new Map();
    for (const s of sites) {
        const key = JSON.stringify([s.file, s.in, s.send, s.kind, s.at ?? null, s.handed ?? false]);
        const row = by.get(key) ?? { ...s, count: 0 };
        row.count++;
        by.set(key, row);
    }
    return [...by.keys()].sort().map((k) => by.get(k));
}
