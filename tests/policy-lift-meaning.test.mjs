// policy-lift-meaning.test.mjs — a policy source that lifts means what it says: a seeded generator writes sources over every
// list and fact of both tables, and each one that lifts is run as plain JavaScript beside its tree and beside the source
// rendered from that tree, over sample calls. The corpus's own agreement rows are in policy-lift.test.mjs.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";

/** What storage holds when the policy store first reads it: the last row's rules, as an earlier version stored them. */
const OLD_RUN = "run-stored-earlier";
const OLD_RULES = [
    ["deny", "argument length", "(c) => c.argv.some((x) => c.argv.length === 3)"],
    ["deny", "the element by the call's name", '(c) => c.argv.some((x) => c.startsWith("g"))'],
    ["deny", "prefix of the list", '(c) => c.argv.startsWith("g")'],
    ["ask", "element index", '(c) => c.argv.some((x) => x[0] === "g")'],
    ["deny", "a list that is not empty", '(c) => (c.argv[0] === "git" && c.paths.some((x) => true))'],
    // What an earlier version stored for `/^un/.test(c.argv[1])`: the prefix as a method, which breaks where argv[1] is missing.
    ["deny", "a regex stored as a method", '(c) => (c.argv[0] === "git" && c.argv[1].startsWith("un"))'],
    ["allow", "a regex stored as a method, allowed", '(c) => (c.argv[0] === "git" && c.argv[1].startsWith("lo"))'],
    ["allow", "a rule that still lifts", '(c) => (c.argv[0] === "git" && c.argv.length === 2)'],
].map(([effect, label, source], i) => ({ id: `old-${i}`, scope: "run", consumer: "sh", effect, label, source, origin: "proposed", created: 1 }));
/** Every write the store made, so the last row can read what became of the rules above. */
const WRITES = [];
globalThis.chrome = {
    runtime: { id: "test", onMessage: { addListener() {} }, getURL: (p) => p },
    storage: {
        local: { get: async (keys) => (Array.isArray(keys) && keys.includes("ml_policies_run") ? structuredClone({ ml_policies_run: { [OLD_RUN]: OLD_RULES } }) : {}), set: async (o) => { WRITES.push(structuredClone(o)); }, remove: async () => {} },
        sync: { get: async (d) => ({ ...(d ?? {}) }), set: async () => {} },
        session: { get: async () => ({}), set: async () => {}, remove: async () => {} },
        onChanged: { addListener() {} },
    },
};

const P = await import("../src/sw/sw-policies.ts");
await P.policiesReady;
const { decide } = await import("../src/sw/sw-shell-call.ts");
const { hostAsks, stepAsks } = await import("../src/sw/sw-asks.ts");
const { TokenStore } = await import("../src/pointers/token-pipe.ts");
const { checkShRule, liftWhy } = await import("../src/sw/sh-proposal.ts");
const { judgeProbes } = await import("../src/sw/sh-probes.ts");
const { effectSet } = await import("../src/effects.ts");
const { liftPolicy, CONSUMER_FIELDS, PAIR } = await import("../src/readonly-exec/policy-lift.ts");
const { evalTree, treeVerdict, renderPredicate, renderSentence, typeAt } = await import("../src/readonly-exec/policy-tree.ts");
const { evalPolicy } = await import("../src/readonly-exec/policy-realm.ts");
const { asView } = await import("./fixtures/policy-tree-cells.mjs");

// --- the generator ---

/** A seeded source of numbers in [0, 1) (mulberry32), so a failure is the same one on every run. */
const seeded = (a) => () => { a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };

/** The values a fact of each kind takes, in the calls and in the constants, few enough that they often meet. */
const POOL = {
    str: ["git", "log", "g", "", "ab"], host: ["a.example", "x.a.example", "b.example"], bool: [true, false], num: [0, 1, 2],
    path: ["/w", "/w/a", "/w/a/b", "/wa"], url: ["https://a.example/x", "https://a.example/x/y", "https://b.example/"],
};

/** Instants the time compares and the calls' own times are drawn from, few enough that they often meet. */
const TIMES = ["2026-01-31T18:00:00Z", "2026-01-31T18:00:01Z", "2026-06-30T00:00:00Z"];

/** Every shape the writer notes; the reach row holds each one to a floor, and noting one that is not here throws. */
const SHAPES = ["string length", "string index", "element length", "element index", "list length", "list as text", "prefix by place", "list index",
    "shadowed name", "negation", "nested quantifier or list", "guarded argument", "guarded resource", "effect query",
    "constant first", "const helper", "time"];

/** Writes sources over one consumer's facts, noting in `shapes` which shapes each one has. */
function writer(rand, root) {
    const pick = (xs) => xs[Math.floor(rand() * xs.length)], q = JSON.stringify;
    const pool = (t) => t.t === "enum" ? t.values : t.t === "nullable" ? [...pool(t.of), null] : POOL[t.t];
    const walk = (fields, at) => Object.entries(fields).flatMap(([k, t]) => {
        const e = `${at}.${k}`;
        if (t.t === "obj") return walk(t.fields, e);
        if (t.t === "effects") return [[`${e}.unknown`, { t: "bool" }], [`${e}.pairs`, { t: "list", elem: PAIR }], [`${e}.reads`, { t: "list", elem: PAIR.fields.res }], [`${e}.writes`, { t: "list", elem: PAIR.fields.res }]];
        return t.t === "absent" || t.t === "opaque" ? [] : [[e, t]];
    });
    const isList = ([, t]) => t.t === "list" || t.t === "argv";
    let shapes, helper;
    const note = (s) => { if (!SHAPES.includes(s)) throw new Error(`the shape ${s} is not listed`); shapes.add(s); };
    const eq = () => pick(["===", "!=="]);
    /** A constant as it is written: itself, or the name of the source's one const helper, which then holds it. */
    const constant = (text) => { if (helper || rand() > 0.08) return text; note("const helper"); helper = text; return "K"; };
    /** A comparison of `e` with a constant, the constant now and then on the left. */
    const cmp = (e, op, text) => { const k = constant(text); if (rand() < 0.67) return `${e} ${op} ${k}`; note("constant first"); return `${k} ${op} ${e}`; };
    /** A test of one value `e` of type `t`; `inElem` when it is a quantifier's element or a part of it. */
    function scalar(e, t, inElem) {
        const text = ["str", "host", "url", "path"].includes((t.t === "nullable" ? t.of : t).t), k = Math.floor(rand() * 3);
        const forms = [() => cmp(e, eq(), q(pick(pool(t)))), () => `${constant(q([pick(pool(t)), pick(pool(t))]))}.includes(${e})`];
        if ((t.t === "nullable" ? t.of : t).t === "bool") forms.push(() => e, () => `!${e}`);
        if (text) forms.push(
            () => `${e}.startsWith(${constant(q(pick(pool(t)) + pick(["", "/"])))})`, () => `/^${pick(["g", "gi", "lo", "un", "\\/w\\/"])}/.test(${e})`, () => `${e}.endsWith(".a.example")`,
            () => { note(inElem ? "element length" : "string length"); return cmp(`${e}.length`, pick(["===", "!==", ">"]), k); },
            () => { note(inElem ? "element index" : "string index"); return cmp(`${e}[${k}]`, eq(), pick(["undefined", q("g")])); },
            () => `${e}.includes(${q(pick(POOL.str))})`);
        return pick(forms)();
    }
    /** A test of the element `x` of a list. */
    function element(x, t) {
        if (t.t === "obj") { const inner = walk(t.fields, x).filter((f) => !isList(f)); return scalar(...pick(inner), true); }
        return scalar(x, t, true);
    }
    /** A test of a list `e`: its length, an element by place, or a quantifier. */
    function list(e, t, c, depth) {
        const roll = rand();
        if (roll < 0.15) { note("list length"); return cmp(`${e}.length`, pick(["===", "!==", ">", "<"]), pick([0, 0, 1, 2, 3])); }
        if (roll < 0.2) { note("list as text"); return pick([`${e}.startsWith(${q(pick(POOL.str))})`, `/^${pick(["g", "un"])}/.test(${e})`, `${e} ${eq()} ${q(pick(POOL.str))}`]); }
        if (roll < 0.27) { note("prefix by place"); const at = `${e}[${Math.floor(rand() * 4)}]`; return pick([`${at}.startsWith(${q(pick(POOL.str))})`, `/^${pick(["g", "un", "(?:gi|lo)", "(?:g|un)"])}/.test(${at})`, `${q([pick(POOL.str), pick(POOL.str)])}.includes(${at})`]); }
        if (roll < 0.35) { note("list index"); return cmp(`${e}[${Math.floor(rand() * 3)}]`, eq(), pick(["undefined", q(pick(POOL.str))])); }
        const m = pick(["some", "every"]), x = pick(["x", "x", c]), elem = t.t === "argv" ? { t: "str" } : t.elem;
        if (x === c) note("shadowed name");
        const parts = [element(x, elem)];
        if (rand() < 0.35) parts.push(rand() < 0.5 ? element(x, elem) : cond(c, depth - 1, true));
        return `${e}.${m}((${x}) => ${parts.join(pick([" && ", " || "]))})`;
    }
    /** A test that can only be made of a value that is there, behind the test that it is. */
    function guarded(c) {
        if (root.fields.argv && rand() < 0.5) {
            note("guarded argument");
            const k = Math.floor(rand() * 3), at = `${c}.argv[${k}]`, p = pick(["g", "gi", "un"]);
            return `(${at} !== undefined && ${pick([`${at}.startsWith(${q(p)})`, `/^${p}/.test(${at})`, `/^(?:${p}|lo)/.test(${at})`])})`;
        }
        note("guarded resource");
        const [kind, test] = pick([["fs", '.path.startsWith("/w/")'], ["net", '.host.endsWith(".a.example")']]);
        const [l, res] = pick([["pairs", "x.res"], ["reads", "x"], ["writes", "x"]]);
        return `${c}.effects.${l}.some((x) => ${res}.kind === ${q(kind)} && ${res}${test})`;
    }
    /** A question of the effect set. */
    function effect(c) {
        note("effect query");
        return pick([() => `${c}.effects.has(${q(pick(PAIR.fields.op.values))})`, () => `${c}.effects.has(${q(pick(PAIR.fields.op.values))}, ${q(pick(PAIR.fields.res.fields.kind.values))})`, () => `${c}.effects.uses(${q(pick(POOL.str.filter(Boolean)))})`])();
    }
    /** A compare with the time, its instant now and then on the left; a time is written in the compare, so never as a helper. */
    function time(c) {
        note("time");
        const op = pick(["<", "<=", ">", ">="]), t = q(pick(TIMES));
        return rand() < 0.67 ? `${c}.now ${op} ${t}` : `${t} ${op} ${c}.now`;
    }
    /** A condition over the call `c`. */
    function cond(c, depth, nested = false) {
        const roll = rand();
        if (depth > 0 && roll < 0.2) return `(${cond(c, depth - 1, nested)} ${pick(["&&", "||"])} ${cond(c, depth - 1, nested)})`;
        if (depth > 0 && roll < 0.27) { note("negation"); return `!(${cond(c, depth - 1, nested)})`; }
        if (depth > 0 && roll < 0.31) return `(${cond(c, depth - 1, nested)} ? ${cond(c, depth - 1, nested)} : ${cond(c, depth - 1, nested)})`;
        if (roll < 0.36) return guarded(c);
        if (roll < 0.4) return effect(c);
        if (roll < 0.43 && !nested) return time(c);
        const all = walk(root.fields, c), lists = all.filter(isList), f = pick(rand() < 0.65 ? lists : all);
        if (isList(f) && nested) note("nested quantifier or list");
        return isList(f) ? list(...f, c, depth) : scalar(...f, false);
    }
    const source = (body) => { shapes = new Set(); helper = undefined; const b = body(); return { src: `${helper === undefined ? "" : `const K = ${helper}; `}(c) => ${b}`, shapes }; };
    return { next: () => source(() => cond("c", 2)), nextGuarded: () => source(() => guarded("c")) };
}

/** The fields a resource of each kind has beside `kind` and `of` (effects.ts, `Resource`); the policy's view shows the others as undefined. */
const OWN = { fs: ["path", "inRoot", "secret", "exists", "topLevel", "isRoot", "names"], net: ["host"], secret: ["name"] };
/** One call's facts, its values from {@link POOL}: a resource holds its own kind's fields, or now and then all of them. */
function facts(rand, root) {
    const pick = (xs) => xs[Math.floor(rand() * xs.length)], some = (n, f) => Array.from({ length: Math.floor(rand() * n) }, f);
    const value = (t) => {
        switch (t.t) {
            case "nullable": return rand() < 0.3 ? null : value(t.of);
            case "enum": return pick(t.values);
            case "argv": return some(5, () => pick(POOL.str));
            case "list": return some(4, () => value(t.elem));
            case "obj": return Object.fromEntries(Object.entries(t.fields).filter(([, x]) => x.t !== "absent" && x.t !== "opaque").map(([k, x]) => [k, value(x)]));
            case "effects": return rand() < 0.15 ? "unknown" : some(4, () => { const { op, res } = value(PAIR), all = rand() < 0.2; return { op, res: Object.fromEntries(Object.entries({ ...res, of: "page" }).filter(([k]) => all || k === "kind" || k === "of" || OWN[res.kind]?.includes(k))) }; });
            default: return pick(POOL[t.t]);
        }
    };
    return value(root);
}
/** The outcome of a source run as plain JavaScript over a call: its value, `null` where a prefix or suffix test met a
 *  missing value, or `"throws elsewhere"` for any other throw, which no tree answers. */
const run = (fn, view) => { try { return !!fn(view); } catch (e) { return /^Cannot read properties of undefined \(reading '(?:startsWith|endsWith)'\)$/.test(e.message) ? null : "throws elsewhere"; } };
/** A source as a function, its const helpers in a scope of their own. */
const compile = (src) => { const i = src.indexOf("(c) =>"); return (0, eval)(`(() => { ${src.slice(0, i)}return ${src.slice(i)}; })()`); };
const TABLES = ["sh", "fetch"];
/** The calls, each judged at a time of its own: `now` stands beside the facts, where the plain JavaScript reads it. */
const calls = (rand, root, n) => Array.from({ length: n }, () => ({ ...asView(facts(rand, root)), now: TIMES[Math.floor(rand() * TIMES.length)] }));

/** The generated sources that lift, for one table, made once: each with its tree and the source rendered from it. */
const made = Object.fromEntries(TABLES.map((name) => {
    const rand = seeded(7), root = CONSUMER_FIELDS[name], w = writer(rand, root), lifted = [], unwritten = [], seen = {};
    for (let i = 0; i < 40_000; i++) {
        const { src, shapes } = w.next();
        for (const s of shapes) seen[s] = (seen[s] ?? 0) + 1;
        const { tree } = liftPolicy(src, name);
        if (!tree) continue;
        let rendered;
        // A list's emptiness inside a quantifier is a quantifier in the tree: no source is written for it, so it is never stored.
        try { rendered = renderPredicate(tree, name); } catch (e) { if (!e.message.endsWith("a quantifier inside a quantifier")) throw e; unwritten.push(src); continue; }
        lifted.push({ src, shapes, tree, rendered });
    }
    return [name, { rand, root, w, lifted, seen, unwritten }];
}));

// --- a source, the source rendered from its tree, and the tree, on every call ---

/** How often each outcome was met over the calls compared, and how often in a source that holds a regex. */
const counts = () => ({ true: 0, false: 0, null: 0, "a regex on a missing argument that matches": 0 });
/** Whether a source tests an argument the call does not have with a regex, and nothing else. */
const REGEX_ONLY = /^\(c\) => (\/\^(?:\\.|[^/\\])*\/)\.test\(c\.argv\[(\d)\]\)$/;

/** Hold a source, the source stored for it and its tree to one outcome on every call, a call that cannot be judged being an outcome. */
function agree({ src, tree, rendered }, root, over, count) {
    const a = compile(src), b = compile(rendered), only = REGEX_ONLY.exec(src);
    for (const c of over) {
        const x = run(a, c), y = run(b, c), t = evalTree(tree, c, root, c.now);
        assert.deepEqual([y, t], [x, x], `${src}\nstored as ${rendered}\non ${JSON.stringify({ ...c, effects: c.effects.unknown ? "unknown" : c.effects.pairs })}\nwritten ${x}, stored ${y}, tree ${t}`);
        count[x]++;
        if (only && c.argv.length <= Number(only[2]) && x === true) count["a regex on a missing argument that matches"]++;
    }
}

test("a source that lifts, the source stored for it and its tree have one outcome on every call, a call that cannot be judged included", () => {
    for (const name of TABLES) {
        const { rand, root, lifted } = made[name], over = calls(rand, root, 40), count = counts();
        for (const l of lifted) agree(l, root, over, count);
        console.log(`  ${name}: ${lifted.length} sources that lift, ${JSON.stringify(count)}`);
        assert.ok(lifted.length > 2_000, `${name}: ${lifted.length}`);
        for (const k of ["true", "false", "null"]) assert.ok(count[k] >= 500, `${name}: ${k}, ${count[k]}`);
    }
});

/** Written forms of an ml.sh rule, as a fixed list: every comparison operator with its constant on either side, const helpers,
 *  lists holding null or undefined, regex groups and escapes, and forms near the edge of what the lifter reads. */
const FORMS = (() => {
    const out = [], both = (e, ops, ks) => { for (const op of ops) for (const k of ks) out.push(`(c) => ${e} ${op} ${k}`, `(c) => ${k} ${op} ${e}`); };
    for (const l of ["c.argv", "c.paths", "c.env.set"]) both(`${l}.length`, ["===", "!==", ">", "<", ">=", "<=", "==", "!="], ["0", "1", "2", "0.0", "00", "-1", "null", "undefined"]);
    for (const f of ["c.program.version", "c.repoConfigRunsCode", "c.cwd.inRoot", "c.argv[0]", "c.argv[1]", "c.mode", "c.paths", "c.argv"]) both(f, ["===", "!==", "==", "!=", "<", ">"], ['"g"', "null", "true", "undefined", "0", '""']);
    for (const k of ["0", '"g"', '["g", "un"]', "null", "undefined", "[undefined]", '[null, "2"]']) for (const b of ["c.argv.length === K", "K === c.argv.length", "K < c.argv.length", "c.argv[1] === K", "K !== c.argv[1]", "K.includes(c.argv[1])", "K.includes(c.program.version)",
        "c.argv[1].startsWith(K)", 'c.argv.some((K) => K.startsWith("g"))', "c.argv.some((x) => x.startsWith(K))", "K", "K.length === 2", 'c.env.set.some((K) => K === "g")', "c.program.version === K"]) out.push(`const K = ${k}; (c) => ${b}`);
    for (const b of ["[undefined].includes(c.argv[1])", '["g", undefined].includes(c.argv[1])', "[null].includes(c.program.version)", "[].includes(c.argv[0])", '["g"].includes(c.argv[0], 1)', 'c.argv[0].startsWith("")',
        "/^/.test(c.argv[0])", "/^(g|)/.test(c.argv[0])", "/^g|h/.test(c.argv[0])", "/^(?:g|u)n/.test(c.argv[1])", "/^\\-x/.test(c.argv[0])", "/^g\\/|/.test(c.argv[0])", "/^(?=g)/.test(c.argv[0])", "/^(?!g)/.test(c.argv[0])", "/^(?<a>g)/.test(c.argv[0])",
        'c["argv"].length === 1', 'c.argv[0.0] === "git"', "c.argv[1.5] === undefined", "!!c.cwd.inRoot", "!c.repoConfigRunsCode", 'c.effects.has("read","net")', 'c.effects.uses("g")', "c.argv.every((x) => c.cwd.inRoot)", "c.paths.every((x) => x.inRoot) && c.argv.length > 0",
        '(c.cwd.inRoot ? c.argv.length === 1 : c.argv[0] === "git")', "(c.repoConfigRunsCode ? true : false)", 'c.program.path.startsWith("/")', 'c.program.path.startsWith("/w//")', "/^\\/w\\/(a|b)\\//.test(c.program.path)", "/^\\/w\\/|x/.test(c.program.path)",
        'c.argv.some(x => x.startsWith("g"), 1)', "c.argv?.length === 1", 'c.argv[0]?.startsWith("g")', "c.argv.some((x, i) => true)", 'c.program.path === "/w/a" === true', "c.cwd.inRoot === c.env.free", '"g" + "" === c.argv[0]', "`g` === c.argv[0]", "(c.cwd.inRoot, true)", "c.cwd.inRoot ?? true", 'typeof c.argv === "object"']) out.push(`(c) => ${b}`);
    return out;
})();

test("every form of a fixed list that lifts says the same as written, as stored and as a tree", () => {
    const { rand, root } = made.sh, over = calls(rand, root, 200), count = counts();
    let lifted = 0;
    for (const src of FORMS) { const { tree } = liftPolicy(src, "sh"); if (!tree) continue; lifted++; agree({ src, tree, rendered: renderPredicate(tree, "sh") }, root, over, count); }
    assert.deepEqual([FORMS.length, new Set(FORMS).size], [1099, 1099]);
    // pin: a number with a leading zero is not read, so the forms written with `00` never lift.
    const zeros = FORMS.filter((src) => src.includes(" 00") || src.includes("00 "));
    assert.equal(zeros.length, 48);
    for (const src of zeros) assert.match(liftPolicy(src, "sh").why, /a number with a leading zero is not supported/, src);
    assert.ok(lifted >= 140, String(lifted));
    console.log(`  fixed list: ${FORMS.length} forms, ${lifted} lift, ${JSON.stringify(count)}`);
});

test("a comparison of a list's length means the same with its constant on either side: one tree, or one reason", () => {
    const MIRROR = { "<": ">", "<=": ">=", ">": "<", ">=": "<=", "===": "===", "!==": "!==" };
    const { rand, root } = made.sh, over = calls(rand, root, 60), lifts = [];
    for (const list of ["c.argv", "c.paths"]) for (const [op, mirror] of Object.entries(MIRROR)) for (const k of [0, 1, 2]) {
        const right = `(c) => ${list}.length ${op} ${k}`, left = `(c) => ${k} ${mirror} ${list}.length`, a = liftPolicy(right, "sh"), b = liftPolicy(left, "sh");
        assert.deepEqual(b, a, `${left} beside ${right}`);
        for (const [src, l] of [[right, a], [left, b]]) if (l.tree) { const f = compile(src); lifts.push(src); for (const c of over) assert.equal(evalTree(l.tree, c, root), f(c), src); }
    }
    for (const src of ["(c) => 0 < c.paths.length", "(c) => 0 < c.argv.length", "(c) => 0 === c.paths.length", "(c) => 2 === c.argv.length"]) assert.ok(lifts.includes(src), `control: ${src} lifts`);
    assert.equal(liftPolicy("(c) => 0 > c.paths.length", "sh").why, "a length compared with a number (arithmetic over lengths)");
});

test("a text test behind the test that its value is there says the same in all three forms on every call, and never throws", () => {
    for (const name of TABLES) {
        const { rand, root, w } = made[name], over = calls(rand, root, 60), hit = { true: 0, false: 0 };
        for (let i = 0; i < 400; i++) {
            const { src } = w.nextGuarded(), { tree, why } = liftPolicy(src, name);
            assert.ok(tree, `${src}: ${why}`);
            const a = compile(src), b = compile(renderPredicate(tree, name));
            for (const c of over) { const t = evalTree(tree, c, root); assert.deepEqual([run(a, c), run(b, c)], [t, t], src); hit[t]++; }
        }
        assert.ok(hit.true > 100 && hit.false > 100, JSON.stringify(hit));
    }
});

// --- a regex reads a missing argument as the text "undefined" ---

/** Every prefix of the text a missing value is to a regex, the empty one and the whole word included, and two that are not. */
const PREFIXES = [...Array.from({ length: 10 }, (_, i) => "undefined".slice(0, i)), "undefinedx", "git"];
/** Argument lists with 0 to 3 words, each word near a prefix above. */
const ARGVS = [[]].concat(...[1, 2, 3].map((n) => ["", "u", "un", "undefined", "undefinedx", "git", "x"].map((w) => Array.from({ length: n }, () => w))));

test("a regex prefix of an argument matches a call without it exactly when it is a prefix of the text undefined, as written, stored and as a tree", () => {
    const { rand, root } = made.sh, base = calls(rand, root, 1)[0];
    for (const p of PREFIXES) for (const k of [0, 2]) for (const [at, wrap] of [["alone", (s) => s], ["negated", (s) => `!(${s})`], ["after another test", (s) => `(c.mode === "nowhere" || ${s})`], ["with a second prefix", (s) => s.replace(`/^${p}/`, `/^(?:zz|${p})/`)]]) {
        const src = `(c) => ${wrap(`/^${p}/.test(c.argv[${k}])`)}`, { tree, why } = liftPolicy(src, "sh");
        assert.ok(tree, `${src}: ${why}`);
        const stored = renderPredicate(tree, "sh"), a = compile(src), b = compile(stored);
        assert.doesNotMatch(stored, /startsWith/, `${src} is stored as a regex: ${stored}`);
        let missing = 0;
        for (const argv of ARGVS) {
            const c = { ...base, argv }, x = run(a, c);
            assert.deepEqual([run(b, c), evalTree(tree, c, root)], [x, x], `${src} on ${JSON.stringify(argv)}`);
            for (const effect of ["allow", "deny", "ask"]) assert.equal(evalPolicy(stored, { ...c, effects: "unknown" }, effect).decision, x ? effect : undefined, `${effect} ${src} on ${JSON.stringify(argv)}`);
            if (argv.length <= k) { missing++; assert.equal(x, "undefined".startsWith(p) !== (at === "negated"), `${src} on ${JSON.stringify(argv)}`); }
        }
        assert.ok(missing > 0);
    }
});

test("a regex with an end stays code, also where it would match the text undefined: no tree holds a suffix or a whole-word regex", () => {
    for (const [re, why] of [["/ed$/", "an unanchored regex"], ["/fined$/", "an unanchored regex"], ["/$/", "an unanchored regex"], ["/^undefined$/", "a regex that is not literal text"], ["/^un$/", "a regex that is not literal text"], ["/^$/", "a regex that is not literal text"],
        ["/^(?:un|undefined$)/", "a regex that is not literal text"], ["/^(?:un|undefined)$/", "a regex that is not literal text"]]) {
        for (const body of [`${re}.test(c.argv[1])`, `!${re}.test(c.argv[1])`, `c.argv.some((x) => ${re}.test(x))`, `c.effects.writes.some((r) => ${re}.test(r.path))`]) assert.deepEqual(liftPolicy(`(c) => ${body}`, "sh"), { why }, body);
        assert.equal(checkShRule(`(c) => c.argv[0] === "git" && ${re}.test(c.argv[1])`, "deny").source, undefined, re);
    }
    assert.ok(liftPolicy("(c) => /^undefined/.test(c.argv[1])", "sh").tree, "control: the same regex without its end");
});

test("the rule in words says a missing argument matches such a regex, and that any argument does where the prefix is empty", () => {
    const words = (body) => renderSentence(liftPolicy(`(c) => ${body}`, "sh").tree, "sh"), GIT = 'c.argv[0] === "git" && ';
    for (const p of PREFIXES) {
        const says = p === "" ? "argv[1] is anything, or is missing" : `argv[1] starts with "${p}"${"undefined".startsWith(p) ? ", or is missing" : ""}`;
        assert.equal(words(`/^${p}/.test(c.argv[1])`), says);
        assert.equal(words(`${GIT}/^${p}/.test(c.argv[1])`), `argv[0] is "git", and ${says.includes(", or") ? `(${says})` : says}`);
        assert.equal(words(`${GIT}!/^${p}/.test(c.argv[1])`), `argv[0] is "git", and not (${says})`);
    }
    assert.equal(words("/^(?:zz|un)/.test(c.argv[2])"), 'argv[2] starts with "zz" or "un", or is missing');
    assert.equal(words("/^(?:zz|)/.test(c.argv[2])"), "argv[2] is anything, or is missing");
    assert.equal(words('c.argv[1].startsWith("un")'), 'argv[1] starts with "un"');
});

test("a prefix test is stored in the form it was written in, on an argument, a path and a URL", () => {
    for (const [name, src, stored = src] of [
        ["sh", '(c) => c.argv[1].startsWith("--x=")'], ["sh", "(c) => /^--x=/.test(c.argv[1])"], ["sh", "(c) => /^un/.test(c.argv[1])"],
        ["sh", '(c) => c.cwd.path.startsWith("/r/")'], ["sh", "(c) => /^\\/r\\//.test(c.cwd.path)"],
        ["sh", "(c) => c.effects.writes.some((x) => /^\\/r\\//.test(x.path))"], ["sh", '(c) => c.effects.writes.some((x) => x.path.startsWith("/r/"))'],
        ["sh", '(c) => c.effects.reads.some((x) => x.host.endsWith(".a.b"))'],
        ["fetch", '(c) => c.url.startsWith("https://a.b/")'], ["fetch", "(c) => /^https:\\/\\/a\\.b\\//.test(c.url)"],
        ["sh", 'const K = "g"; (c) => c.argv.some((K) => K.startsWith("g"))', '(c) => c.argv.some((x) => x.startsWith("g"))'],
    ]) assert.equal(renderPredicate(liftPolicy(src, name).tree, name), stored);
});

// --- a list whose elements do not all have the value ---

test("a list is judged in its order: a resource without the value stops the judging, unless an earlier one has decided", () => {
    const { rand, root } = made.sh, base = calls(rand, root, 1)[0];
    const file = { kind: "fs", path: "/r/x" }, other = { kind: "fs", path: "/q/x" }, net = { kind: "net", host: "a.b" };
    const on = (writes) => ({ ...base, effects: { unknown: false, pairs: [], reads: [], writes, has: () => false, uses: () => false } });
    const SOME = '(c) => c.effects.writes.some((r) => r.path.startsWith("/r/"))', EVERY = '(c) => c.effects.writes.every((r) => r.path.startsWith("/r/"))';
    for (const [src, writes, want] of [
        [SOME, [net, file], null], [SOME, [file, net], true], [SOME, [other, net], null], [SOME, [other], false], [SOME, [], false],
        [EVERY, [net, other], null], [EVERY, [other, net], false], [EVERY, [file, net], null], [EVERY, [file], true],
        [SOME.replace('r.path.startsWith("/r/")', "/^\\/r\\//.test(r.path)"), [net, file], true],
    ]) {
        const { tree } = liftPolicy(src, "sh"), c = on(writes);
        assert.deepEqual([run(compile(src), c), run(compile(renderPredicate(tree, "sh")), c), evalTree(tree, c, root)], [want, want, want], `${src} on ${JSON.stringify(writes)}`);
        assert.deepEqual(["allow", "deny", "ask"].map((e) => treeVerdict(tree, c, root, e)), want === null ? [false, null, null] : [want, want, want], src);
    }
});

// --- what the generator reaches ---

/** The ops of the tree, read from its type in policy-lift.ts. */
const OPS_OF_TREE = (() => {
    const text = readFileSync(new URL("../src/readonly-exec/policy-lift.ts", import.meta.url), "utf8");
    const type = text.slice(text.indexOf("export type PolicyTree ="), text.indexOf("/** What the lifter answers"));
    return [...new Set([...type.matchAll(/\{ op: ((?:"\w+"(?: \| )?)+)/g)].flatMap((m) => [...m[1].matchAll(/"(\w+)"/g)].map((x) => x[1])))];
})();

/** Every place a table has a value or a list, from the table: `[path, type, the element's list]`, a quantifier's element after "@". */
function places(root) {
    const out = [];
    const inside = (t, path, list) => {
        if (t.t === "absent" || t.t === "opaque") return;
        if (t.t === "obj") { for (const [k, x] of Object.entries(t.fields)) inside(x, [...path, k], list); return; }
        if (t.t === "effects") { for (const k of ["unknown", "pairs", "reads", "writes"]) inside(typeAt(t, [k], undefined, true), [...path, k], list); return; }
        out.push([path, t, list]);
        if (list) return;
        if (t.t === "argv") { out.push([[...path, 0], { t: "str" }, undefined]); inside({ t: "str" }, ["@"], path); }
        if (t.t === "list") inside(t.elem, ["@"], path);
    };
    inside(root, [], undefined);
    return out;
}
const at = (path) => (path[0] === "@" ? ["x", ...path.slice(1)] : ["c", ...path]).map((s, i) => typeof s === "number" ? `[${s}]` : i ? `.${s}` : s).join("");
/** The sources that would make each op at one place; an op with none here fails the row. */
const MAKES = {
    all: () => ["true"], any: () => ["false"], not: () => ["!(true)"],
    is: (e) => ['"g"', '"GET"', '"fs"', '"read"', '"host"', '"host-plain"', '"fetch"', "true", "0", "null"].map((v) => `${e} === ${v}`),
    oneOf: (e) => ['"g"', '"GET"', '"fs"', '"read"', '"host"', '"host-plain"', '"fetch"', "true", "0", "null"].map((v) => `[${v}].includes(${e})`),
    under: (e) => [`${e}.startsWith("/w/")`, `${e}.startsWith("https://a.example/")`, `${e}.endsWith(".a.example")`],
    startsWith: (e) => [`${e}.startsWith("g")`], argCount: (e) => [`${e}.length === 1`],
    some: (e) => [`${e}.some((x) => true)`], every: (e) => [`${e}.every((x) => true)`],
    time: () => [`c.now < "${TIMES[0]}"`],
    has: () => ['c.effects.has("read")'], uses: () => ['c.effects.uses("g")'], unknown: () => ["c.effects.unknown"],
};
/** A place without its index, so argv's arguments are one place. */
const cellOf = (op, field, list) => `${op} ${[...(list ?? []), ...(field ?? [])].map((s) => typeof s === "number" ? "[k]" : s).join(".")}`;
/** Every (op, place) in a tree. */
function cellsIn(tree, list, out = new Set()) {
    const { op } = tree;
    if (op === "all" || op === "any") { out.add(op); tree.of.forEach((t) => cellsIn(t, list, out)); }
    else if (op === "not") { out.add(op); cellsIn(tree.of, list, out); }
    else if (op === "some" || op === "every") { out.add(cellOf(op, tree.list)); cellsIn(tree.test, tree.list, out); }
    else out.add(tree.field ? cellOf(op, tree.field, tree.field[0] === "@" ? list : undefined) : op);
    return out;
}

test("the generator makes every op the lifter makes at every place of both tables, and every shape it lists", () => {
    assert.deepEqual(OPS_OF_TREE.toSorted(), Object.keys(MAKES).toSorted(), "the ops of PolicyTree are the ones this row has a source for");
    for (const name of TABLES) {
        const { root, lifted, seen } = made[name], want = new Set(), got = new Map();
        for (const [path, , list] of places(root)) for (const op of OPS_OF_TREE) for (const body of MAKES[op](at(path))) {
            const { tree } = liftPolicy(`(c) => ${list ? `c.${list.join(".")}.some((x) => ${body})` : body}`, name);
            if (tree) for (const cell of cellsIn(tree)) want.add(cell);
        }
        for (const { tree } of lifted) for (const cell of cellsIn(tree)) got.set(cell, (got.get(cell) ?? 0) + 1);
        const thin = [...want].filter((c) => (got.get(c) ?? 0) < 5), unasked = [...got.keys()].filter((c) => !want.has(c));
        assert.deepEqual({ thin, unasked }, { thin: [], unasked: [] }, name);
        for (const op of OPS_OF_TREE) if (name === "sh" || (op !== "argCount" && op !== "startsWith")) assert.ok([...want].some((c) => c.split(" ")[0] === op), `${name}: no source makes ${op}`);
        const none = SHAPES.filter((s) => (seen[s] ?? 0) < 20 && !(name === "fetch" && /argument|by place|as text|list index/.test(s)));
        assert.deepEqual(none, [], name);
        for (const shape of ["constant first", "const helper"]) { const n = lifted.filter((l) => l.shapes.has(shape)).length; assert.ok(n >= 500, `${name}: ${shape}, ${n} that lift`); }
        console.log(`  ${name}: ${want.size} places, the rarest made ${Math.min(...[...want].map((c) => got.get(c)))} times`);
    }
});

// --- one argument is text, and the list of them is not ---

/** Why a source stays code, or its tree. */
const why = (src, name = "sh") => { const l = liftPolicy(src, name); return l.why ?? l.tree; };

test("the length, an index and a whole-list reading of an argument stay code, negated and in both quantifiers", () => {
    const LENGTH = "a string's length", INDEX = "an index other than argv[n] with n a whole number written in the code", LIST = /on argv, which is a list$/;
    for (const m of ["some", "every"]) for (const wrap of [(b) => b, (b) => `!(${b})`, (b) => `x.startsWith("g") && ${b}`]) for (const eq of ["===", "!=="]) {
        for (const x of ["x", "c"]) {
            assert.equal(why(`(c) => c.argv.${m}((${x}) => ${wrap(`${x}.length ${eq} 3`).replaceAll("x.", `${x}.`)})`), LENGTH);
            for (const v of ['"g"', "undefined"]) assert.equal(why(`(c) => c.argv.${m}((${x}) => ${wrap(`${x}[0] ${eq} ${v}`).replaceAll("x.", `${x}.`)})`), INDEX);
        }
    }
    for (const m of ["some", "every"]) for (const inner of ["some", "every"]) {
        assert.equal(liftWhy(why(`(c) => c.argv.${m}((x) => x.${inner}((y) => y.startsWith("g")))`)), "a method call the rule language does not have");
        for (const [list, body] of [["argv", 'y.startsWith("g")'], ["paths", "y.inRoot"], ["effects.reads", 'y.kind === "fs"']]) assert.equal(why(`(c) => c.argv.${m}((x) => c.${list}.${inner}((y) => ${body}))`), "a quantifier inside a quantifier");
    }
    for (const not of ["", "!"]) for (const t of ['c.argv.startsWith("g")', "/^g/.test(c.argv)", "/^(?:g|l)/.test(c.argv)"]) assert.match(why(`(c) => ${not}${t}`), LIST);
    // Controls: the tests of an argument and of the list that the fragment has.
    assert.deepEqual(why('(c) => c.argv.some((x) => x.startsWith("g"))'), { op: "some", list: ["argv"], test: { op: "startsWith", field: ["@"], values: ["g"] } });
    assert.deepEqual(why("(c) => c.argv.length === 3"), { op: "argCount", values: [3] });
    assert.deepEqual(why("(c) => c.argv.some((x) => c.argv.length === 3)"), { op: "some", list: ["argv"], test: { op: "argCount", values: [3] } });
});

test("a quantifier's parameter hides the function's, on every list of both tables, and its stored source names it x", () => {
    const TESTS = { word: ['N.startsWith("g")'], str: ['N === "g"', '["g", "log"].includes(N)'], arg: ["N.arg === 0", "!N.inRoot"], op: ['N.op === "read"', 'N.res.kind === "fs"'], kind: ['N.kind === "fs"', '["fs", "net"].includes(N.kind)'] };
    let rows = 0;
    for (const name of TABLES) {
        const { rand, root } = made[name], over = calls(rand, root, 60);
        for (const [path, t] of places(root).filter(([, t, list]) => !list && (t.t === "list" || t.t === "argv"))) {
            const kind = t.t === "argv" ? "word" : t.elem.t !== "obj" ? "str" : Object.keys(TESTS).find((k) => k in t.elem.fields);
            for (const m of ["some", "every"]) for (const body of TESTS[kind]) for (const not of ["", "!"]) {
                const src = `(c) => ${not}c.${path.join(".")}.${m}((c) => ${body.replaceAll("N", "c")})`, plain = `(c) => ${not}c.${path.join(".")}.${m}((x) => ${body.replaceAll("N", "x")})`;
                const { tree, why } = liftPolicy(src, name);
                assert.ok(tree, `${src}: ${why}`);
                assert.deepEqual(tree, liftPolicy(plain, name).tree, src);
                const stored = renderPredicate(tree, name);
                assert.match(stored, /\(\(x\) => /);
                assert.deepEqual(liftPolicy(stored, name).tree, tree, stored);
                const f = compile(src), g = compile(stored);
                for (const c of over) assert.deepEqual([run(g, c), evalTree(tree, c, root)], [run(f, c), run(f, c)], src);
                rows++;
            }
        }
    }
    assert.ok(rows >= 60, String(rows));
});

test("a proposed rule that reads an argument's length, its index or the list as text is refused before a card, with the reason", () => {
    for (const [t, reason] of [["c.argv.some((x) => x.length === 3)", "a string's length"], ['c.argv.some((x) => x[0] === "g")', "an index other than argv[n] with n a whole number written in the code"], ['c.argv.startsWith("g")', "a method call the rule language does not have"]]) {
        const r = checkShRule(`(c) => c.argv[0] === "git" && ${t}`, "deny");
        assert.ok(r.error?.includes(reason), `${t}: ${r.error}`);
    }
    assert.equal(checkShRule('(c) => c.argv[0] === "git" && c.argv.some((x) => c.argv.length === 3)', "deny").error, undefined, "control: the count of arguments, from inside a quantifier");
    assert.equal(checkShRule('(c) => c.argv[0] === "git" && c.argv.some((x) => x.startsWith("--f"))', "deny").error, undefined, "control");
});

test("a rule that lifts to a tree no source is written for, a list's emptiness inside a quantifier, is refused before a card", () => {
    const refusal = checkShRule('(c) => c.argv[0] === "git" && c.argv.some((x) => c.paths.length === 0)', "deny").error;
    assert.match(refusal, /too large or too intricate/);
    const all = made.sh.unwritten;
    assert.ok(all.length >= 20, String(all.length));
    for (const src of all) {
        assert.match(src, /\.(?:some|every)\(\(\w+\) => .*\.length/, src);
        assert.equal(checkShRule(src.replace("(c) => ", '(c) => c.argv[0] === "git" && '), "deny").source, undefined, src);
    }
});

// --- what the product does with a rule that breaks ---

const CALL = { argv: ["git"], program: { path: "/usr/bin/git", inRoot: false, version: null }, cwd: { path: "/w", inRoot: true }, env: { set: [], free: true }, secrets: [], paths: [], repo: null, repoConfigRunsCode: false,
    effects: [{ op: "read", res: { kind: "net", host: "a.example" } }], described: true, annotated: true, why: [], runner: false, mode: "host", sandboxed: false, placement: "host-plain" };

test("a stored rule that breaks on a call: an allow has no opinion, a deny and an ask put the call to the person", () => {
    const judge = (runId) => P.judgeCall(runId, "sh", CALL, "host-plain");
    let n = 0;
    assert.equal(judge("run-breaks").decision, undefined, "control: no rule, no answer");
    for (const src of ['(c) => c.argv[1].startsWith("-")', '(c) => !c.argv[1].startsWith("-")', '(c) => c.effects.reads.some((x) => x.path.startsWith("/w/"))']) for (const effect of ["allow", "deny", "ask"]) {
        const source = renderPredicate(liftPolicy(src, "sh").tree, "sh"), p = P.addRunPolicy(`run-breaks-${n++}`, { consumer: "sh", effect, source, label: "Breaks", origin: "proposed" });
        const j = judge(`run-breaks-${n - 1}`);
        assert.equal(j.broken.length, 1, `${source} broke`);
        assert.deepEqual([j.decision, j.brokenAsk?.policy.id], effect === "allow" ? [undefined, undefined] : ["ask", p.id], `${effect} ${source}`);
    }
    // The same tests written as a regex are judged on the call, and stored as the regex.
    for (const [src, fires] of [["(c) => /^-/.test(c.argv[1])", false], ["(c) => !/^-/.test(c.argv[1])", true], ["(c) => /^un/.test(c.argv[1])", true], ["(c) => c.effects.reads.some((x) => /^\\/w\\//.test(x.path))", false]]) for (const effect of ["allow", "deny", "ask"]) {
        P.addRunPolicy(`run-breaks-${n++}`, { consumer: "sh", effect, source: renderPredicate(liftPolicy(src, "sh").tree, "sh"), label: "Judged", origin: "proposed" });
        const j = judge(`run-breaks-${n - 1}`);
        assert.deepEqual([j.broken.length, j.decision], [0, fires ? effect : undefined], `${effect} ${src}`);
    }
});

test("a proposal is refused when its stored source breaks on a probe its tree is judged on, or the other way round", () => {
    const GIT = '(c) => c.argv[0] === "git" && ', at = (body) => { const r = checkShRule(GIT + body); assert.equal(r.error, undefined, body); return r; };
    const method = at('!c.argv[1].startsWith("-")'), regex = at("!/^-/.test(c.argv[1])");
    for (const effect of ["allow", "deny", "ask"]) {
        for (const r of [method, regex]) assert.equal(judgeProbes(r.tree, r.source, effect, r.breadth), undefined, `control: ${effect} ${r.source}`);
        assert.ok("disagree" in judgeProbes(regex.tree, method.source, effect, regex.breadth), `${effect}: the source breaks, the tree does not`);
        assert.ok("disagree" in judgeProbes(method.tree, regex.source, effect, method.breadth), `${effect}: the tree cannot be judged, the source can`);
    }
});

test("in a run with nobody to ask, a call an allow covers runs, and with a deny beside it that breaks it is refused", async () => {
    const GIT = { argv: ["git", "push"], program: { path: "/usr/bin/git", inRoot: false, fingerprint: "1:2:3:4" }, cwd: { path: "/w/proj", inRoot: true }, env: { set: [], secrets: [], free: true }, repo: null, repoConfigRunsCode: null, paths: [], effects: "unknown", mode: "host", sandboxed: true, placement: "host-sandbox" };
    const settle = async (runId, effects) => {
        for (const [effect, source] of effects) P.addRunPolicy(runId, { consumer: "sh", effect, source, label: `The ${effect}`, origin: "person" });
        const ctl = new AbortController(), unhost = hostAsks({ runId, unattended: true, routing: "ui", signal: ctl.signal, emit: () => {}, stepOf: () => 1, running: () => true, waitMs: 5000 });
        try { return { r: await decide({ runId, seq: 3, local: { step: 1, seq: 3 }, signal: ctl.signal, tokens: new TokenStore(), origin: () => ({}) }, GIT), states: (stepAsks(runId, 3) ?? []).map((a) => a.state) }; } finally { unhost(); ctl.abort(); }
    };
    const ALLOW = ["allow", '(c) => c.argv[0] === "git"'], DENY = ["deny", '(c) => c.argv[2].startsWith("-")'];
    const free = await settle("run-nobody-allow", [ALLOW]);
    assert.ok(!("refused" in free.r), `control: ${JSON.stringify(free.r)}`);
    const held = await settle("run-nobody-deny", [ALLOW, DENY]);
    assert.ok("refused" in held.r, JSON.stringify(held.r));
    assert.deepEqual(held.states, ["unattended"], "put to the person, who is not there");
});

test("the tree is evaluated only where a proposal is checked: the running rule is always the stored source", () => {
    const files = readdirSync(new URL("../src/", import.meta.url), { recursive: true }).filter((f) => /\.tsx?$/.test(f) && !/\.gen\.ts$/.test(f) && !f.endsWith("policy-tree.ts"));
    const users = files.filter((f) => /import \{[^}]*\b(?:evalTree|treeVerdict)\b[^}]*\} from "[^"]*policy-tree"|import\("[^"]*policy-tree"\)|\* as \w+ from "[^"]*policy-tree"/.test(readFileSync(new URL(`../src/${f}`, import.meta.url), "utf8")));
    assert.deepEqual(users.toSorted(), ["sw/sh-probes.ts", "sw/sh-ways.ts"]);
});

// --- rules stored before this change ---

test("rules stored earlier load as they were written, are judged by their source, and the ones that no longer lift say so", () => {
    const held = P.runPolicies(OLD_RUN);
    assert.deepEqual(held, OLD_RULES, "every stored field as it was");
    const id = (label) => held.find((p) => p.label === label).id;
    assert.deepEqual(P.policyView().notDerived.toSorted(), ["prefix of the list", "element index", "the element by the call's name"].map(id).toSorted());
    // One rule at a time beside the source's own answer.
    for (const p of OLD_RULES) for (const argv of [["git"], ["git", "log"], ["a", "b", "c"], ["log"]]) {
        const facts = { ...CALL, argv }, said = run(compile(p.source), { ...facts, effects: effectSet(facts.effects) });
        P.addRunPolicy(`${p.id}-${argv}`, { consumer: "sh", effect: p.effect, source: p.source, label: p.label, origin: "proposed" });
        const j = P.judgeCall(`${p.id}-${argv}`, "sh", facts, "host-plain");
        const breaks = typeof said !== "boolean";
        assert.equal(j.decision, breaks ? (p.effect === "allow" ? undefined : "ask") : said ? p.effect : undefined, `${p.effect} ${p.source} on ${argv}`);
        assert.equal(j.broken.length, breaks ? 1 : 0);
    }
    assert.deepEqual(P.runPolicies(OLD_RUN), OLD_RULES, "judging rewrote nothing in memory");
    const runs = WRITES.map((w) => w[P.RUN_POLICIES_KEY]).filter(Boolean);
    assert.ok(runs.length >= OLD_RULES.length, `control: adding a rule writes the sessions' rules (${runs.length} writes)`);
    for (const w of runs) assert.deepEqual(w[OLD_RUN], OLD_RULES, "no write replaced or dropped a stored rule");
});
