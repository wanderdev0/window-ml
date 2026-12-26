// redteam-python-ml-points-page.test.mjs — the page's side of Python's `ml.Point` and `ml.Box` (#2790): a hostile page
// gets no type, no mint member and no token from them; its `ml.pythonExec` answer carries the numbers only; and no
// PYTHON_EXEC payload field, enumerated from the contract's own declaration and the page route's reads, can start a mint.
//
// The page sender is the real router (tests/helpers.js loadBackground) with a fake sandbox; the page's `window.ml` is
// the real DOM world (`loadDomWorld`). No Pyodide is needed here.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { POINTS_MAX_TOKENS, POINTS_MAX_DEPTH, POINTS_MAX_COORD } from "../src/python/ml-points.ts";

const require = createRequire(import.meta.url);
const { loadBackground, loadDomWorld } = require("./helpers");

const ROOT = path.resolve(import.meta.dirname, "..");
const CONFIG = { chatUrl: "http://host/api/chat/completions", apiKey: "sk-SECRET", model: "default-model", apiFormat: "openai", ocrModel: "" };
const LOCAL = { ml_site_schema: 2, ml_site_selfapprove: ["https://evil.example"] };
const PAGE = { tab: { id: 9, url: "https://evil.example/attack" }, url: "https://evil.example/attack" };
const TOKEN = /@(pt|box):\d+/;

/** Keys at the top level of a JS object literal starting at `open` (shorthand names included; spreads skipped). */
function topKeys(src, open) {
    const out = [];
    let depth = 0, quote = null;
    for (let i = open; i < src.length; i++) {
        const c = src[i];
        if (quote) { if (c === "\\") i++; else if (c === quote) quote = null; continue; }
        if (c === "\"" || c === "'" || c === "`") { quote = c; continue; }
        if (c === "{") { depth++; continue; }
        if (c === "}") { depth--; if (depth === 0) break; continue; }
        if (depth !== 1) continue;
        const m = src.slice(i).match(/^(?:[A-Za-z_]\w*)/);
        if (!m) continue;
        const name = m[0];
        const after = src.slice(i + name.length).match(/^\s*/)[0].length;
        const next = src[i + name.length + after];
        if (next === ":" || next === "," || next === "}") {
            let j = i - 1;
            while (j > open && /\s/.test(src[j])) j--;
            if (next === ":" || src[j] === "{" || src[j] === ",") out.push(name);
        }
        i += name.length - 1;
    }
    return out;
}

/** The PYTHON_EXEC payload fields, derived from the contract's own type and the route's own reads, not a typed list. */
function payloadFields() {
    const contract = fs.readFileSync(path.join(ROOT, "src/contract.ts"), "utf8");
    const decl = contract.match(/pythonExec\(code: string, opts\?: \{([^}]*)\}/);
    assert.ok(decl, "src/contract.ts no longer declares ml.pythonExec's opts");
    const fromContract = [...decl[1].matchAll(/(\w+)\??:/g)].map((m) => m[1]);
    const facade = fs.readFileSync(path.join(ROOT, "src/ml/ml-python.ts"), "utf8");
    const at = facade.indexOf('"PYTHON_EXEC_RESPONSE"');
    const open = facade.indexOf("{", at);
    assert.ok(at > 0 && open > at, "src/ml/ml-python.ts no longer builds its PYTHON_EXEC payload in one literal");
    const fromFacade = topKeys(facade, open);
    const sw = fs.readFileSync(path.join(ROOT, "src/sw/sw-python.ts"), "utf8");
    const fromRoute = [...sw.matchAll(/payload\??\.([A-Za-z_]\w*)/g)].map((m) => m[1]);
    return { all: [...new Set([...fromContract, ...fromFacade, ...fromRoute])].sort(), fromContract, fromFacade, fromRoute };
}

/** The spec's shape of a page's `points` report (docs/spec/ML_PYTHON.md, "ml.Point and ml.Box"): exactly
 *  `{ points: [[path, numbers], …], total, cut }`, each path keys and indexes into the returned value, each
 *  numbers two or four finite coordinates, the value at that path holding exactly those numbers, and no token
 *  or pointer anywhere in it. */
function assertPointsShape(md, value, label) {
    const keys = [];
    const walk = (x) => {
        if (Array.isArray(x)) { x.forEach(walk); return; }
        if (x && typeof x === "object") for (const k of Object.keys(x)) { keys.push(k); walk(x[k]); }
    };
    walk(md);
    for (const k of keys) assert.ok(!/token|pointer|mint/i.test(k), `${label}: a ${k} key in the points report`);
    assert.deepEqual(Object.keys(md).sort(), ["cut", "points", "total"], `${label}: the report's keys`);
    assert.equal(typeof md.cut, "boolean", `${label}: cut is a boolean`);
    assert.ok(Array.isArray(md.points) && md.points.length <= POINTS_MAX_TOKENS, `${label}: at most ${POINTS_MAX_TOKENS} listed`);
    assert.ok(Number.isInteger(md.total) && md.total >= md.points.length, `${label}: total`);
    for (const entry of md.points) {
        assert.ok(Array.isArray(entry) && entry.length === 2, `${label}: an entry is [path, numbers]: ${JSON.stringify(entry)}`);
        const [p, nums] = entry;
        assert.ok(Array.isArray(p) && p.length <= POINTS_MAX_DEPTH, `${label}: path ${JSON.stringify(p)}`);
        assert.ok(p.every((k) => typeof k === "string" || (Number.isInteger(k) && k >= 0)), `${label}: path holds keys and indexes only: ${JSON.stringify(p)}`);
        assert.ok(Array.isArray(nums) && (nums.length === 2 || nums.length === 4), `${label}: two or four numbers: ${JSON.stringify(nums)}`);
        assert.ok(nums.every((n) => typeof n === "number" && Number.isFinite(n) && Math.abs(n) <= POINTS_MAX_COORD), `${label}: finite coordinates: ${JSON.stringify(nums)}`);
        let at = value;
        for (const k of p) at = at[k];
        const want = nums.length === 2 ? { x: nums[0], y: nums[1] } : { left: nums[0], top: nums[1], right: nums[2], bottom: nums[3] };
        assert.deepEqual(at, want, `${label}: the value at ${JSON.stringify(p)} holds the numbers`);
    }
    assert.ok(!/@(pt|box|tool):/.test(JSON.stringify(md)), `${label}: a token or pointer in the points report: ${JSON.stringify(md)}`);
}

test("the payload field set is enumerated from the contract declaration and the route's reads", () => {
    const { all, fromContract, fromFacade, fromRoute } = payloadFields();
    assert.ok(fromContract.includes("image") && fromContract.includes("keep"), `contract opts parsed: ${fromContract}`);
    assert.ok(fromFacade.includes("code") && fromFacade.includes("image") && fromFacade.includes("stream"), `facade payload parsed: ${fromFacade}`);
    assert.ok(fromRoute.includes("complete") && fromRoute.includes("benchReset") && fromRoute.includes("noTimeout"), `route reads parsed: ${fromRoute}`);
    for (const f of ["code", "image", "keep", "stream", "hoisted", "complete", "benchReset", "persist", "noTimeout", "env"]) {
        assert.ok(all.includes(f), `enumerated payload fields lack ${f}: ${all}`);
    }
});

test("the page's window.ml has no Point, no Box, and no mint member on it or its chain; pythonExec is present", () => {
    const world = loadDomWorld("", { url: PAGE.url });
    const ml = world.ml;
    assert.equal(typeof ml.pythonExec, "function", "positive control: the page still has ml.pythonExec");
    assert.equal(ml.Point, undefined);
    assert.equal(ml.Box, undefined);
    assert.equal(ml._mintToken, undefined);
    for (const n of ["Point", "Box", "point", "box", "_point", "_box", "mint", "mintPoints", "mintPoint", "mintBox", "_mintToken", "mintToken"]) {
        assert.equal(Object.prototype.hasOwnProperty.call(ml, n), false, `ml.${n} is an own property`);
    }
    const names = [];
    for (let o = ml; o && o !== Object.prototype; o = Object.getPrototypeOf(o)) {
        for (const k of Object.getOwnPropertyNames(o)) {
            names.push(k);
            if (/mint/i.test(k)) assert.fail(`ml exposes a mint member: ${k}`);
            const d = Object.getOwnPropertyDescriptor(o, k);
            for (const fn of [d?.value, d?.get, d?.set]) if (typeof fn === "function" && /mint/i.test(fn.name)) assert.fail(`ml.${k} is a mint function`);
        }
    }
    assert.ok(!names.includes("Point") && !names.includes("Box"), "ml's chain names Point or Box");
});

test("page pythonExec's plain answer is the numbers with no points field and no token, and the sandbox run is page:9 with no mint field", async () => {
    const seen = [];
    const bg = loadBackground({ config: CONFIG, local: LOCAL, onPyRun: (m) => { seen.push(m); return { ok: true, value: m.code.includes("[") ? [{ x: 1, y: 2 }] : { x: 1, y: 2 }, stdout: "" }; } });
    for (const [code, want] of [["return {'x': 1, 'y': 2}", { x: 1, y: 2 }], ["return [ml.Point(1, 2)]", [{ x: 1, y: 2 }]]]) {
        seen.length = 0;
        const res = await bg.send({ type: "PYTHON_EXEC", payload: { code } }, PAGE);
        assert.equal(res.error, undefined, res.error);
        assert.equal(res.data.ok, true);
        assert.deepEqual(res.data.value, want, code);
        assert.equal("points" in res.data, false, `plain answer carries a points field: ${code}`);
        assert.ok(!TOKEN.test(JSON.stringify(res)), `a token reached the page: ${code}: ${JSON.stringify(res)}`);
        assert.equal(seen.length, 1, "the run reached the sandbox");
        const run = seen[0];
        assert.equal(run.type, "PY_RUN");
        assert.equal(run.principal, "page:9");
        assert.equal(run.hardened, true);
        for (const k of Object.keys(run)) assert.ok(!/mint|token|points/i.test(k), `a page's PY_RUN carries ${k}`);
    }
});

test("a cell returning ml.Point to a page: numbers only, no token anywhere; the worker's points metadata is recorded, never a token", async () => {
    const points = { points: [[[0], [1, 2]]], total: 1, cut: false };
    const seen = [];
    const bg = loadBackground({ config: CONFIG, local: LOCAL, onPyRun: (m) => { seen.push(m); return { ok: true, value: [{ x: 1, y: 2 }], points, stdout: "" }; } });
    const res = await bg.send({ type: "PYTHON_EXEC", payload: { code: "return [ml.Point(1, 2)]" } }, PAGE);
    assert.equal(res.error, undefined, res.error);
    assert.deepEqual(res.data.value, [{ x: 1, y: 2 }]);
    assert.ok(!TOKEN.test(JSON.stringify(res)), `a token reached the page: ${JSON.stringify(res)}`);
    for (const k of Object.keys(seen[0])) assert.ok(!/mint|token|points/i.test(k), `PY_RUN carries ${k}`);
    assert.equal(seen[0].principal, "page:9");
    // The sandbox's own points report rides the answer when the worker sent one (no token; the page built them itself).
    assert.deepEqual(res.data.points, points, "the sandbox's own points report rides the page's answer");
    const plain = loadBackground({ config: CONFIG, local: LOCAL, onPyRun: () => ({ ok: true, value: { x: 1, y: 2 }, stdout: "" }) });
    const r2 = await plain.send({ type: "PYTHON_EXEC", payload: { code: "return {'x': 1, 'y': 2}" } }, PAGE);
    assert.equal("points" in r2.data, false);
});

test("points on a page's pythonExec answer: paths are keys and indexes into the returned value, numbers two or four finite coordinates, no token and no pointer", async () => {
    const cases = [
        ["a root point", { x: 1, y: 2 }, { points: [[[], [1, 2]]], total: 1, cut: false }],
        ["a nested point and box, a string key and an index, a negative float", { a: [{ x: 1, y: 2 }, { k: { left: 3, top: 4, right: 5, bottom: 6 } }], "7": { x: -1.5, y: 2.5 } },
            { points: [[["a", 0], [1, 2]], [["a", 1, "k"], [3, 4, 5, 6]], [["7"], [-1.5, 2.5]]], total: 3, cut: false }],
        ["indexes only, more found than listed", [0, 1, { x: 2, y: 3 }], { points: [[[2], [2, 3]]], total: 5, cut: false }],
        ["a search that stopped short", { a: 1 }, { points: [], total: 0, cut: true }],
        ["the coordinate boundary", { x: 1e6, y: -1e6 }, { points: [[[], [1e6, -1e6]]], total: 1, cut: false }],
    ];
    for (const [label, value, points] of cases) {
        const bg = loadBackground({ config: CONFIG, local: LOCAL, onPyRun: () => ({ ok: true, value, points, stdout: "" }) });
        const res = await bg.send({ type: "PYTHON_EXEC", payload: { code: "return it" } }, PAGE);
        assert.equal(res.error, undefined, `${label}: ${res.error}`);
        assert.deepEqual(res.data.value, value, `${label}: the numbers only`);
        assert.deepEqual(res.data.points, points, `${label}: the page's answer carries the sandbox's report unchanged`);
        assertPointsShape(res.data.points, res.data.value, label);
        assert.ok(!/@(pt|box|tool):/.test(JSON.stringify(res)), `${label}: a token or pointer reached the page`);
    }
    for (const [label, md, value] of [
        ["a report with no cut", { points: [[[0], [1, 2]]], total: 1 }, [{ x: 1, y: 2 }]],
        ["three numbers", { points: [[[], [1, 2, 3]]], total: 1, cut: false }, { x: 1, y: 2 }],
        ["a path that is not keys and indexes", { points: [[[{}], [1, 2]]], total: 1, cut: false }, [{ x: 1, y: 2 }]],
        ["a token written into a path", { points: [[["@pt:00000001"], [1, 2]]], total: 1, cut: false }, { "@pt:00000001": { x: 1, y: 2 } }],
    ]) {
        assert.throws(() => assertPointsShape(md, value, "control"), assert.AssertionError, `control: ${label} fails the shape check`);
    }
});

test("no enumerated PYTHON_EXEC payload field starts a mint: every field sent true leaves no token, no points field, no mint field on PY_RUN", async () => {
    const { all } = payloadFields();
    const bg = loadBackground({ config: CONFIG, local: LOCAL, onPyRun: () => ({ ok: true, value: { x: 1, y: 2 }, stdout: "" }) });
    for (const field of all) {
        if (field === "code") continue;
        bg.pyRuns.length = 0;
        const res = await bg.send({ type: "PYTHON_EXEC", payload: { code: "return {'x': 1, 'y': 2}", [field]: true } }, PAGE);
        const text = JSON.stringify(res);
        assert.ok(!TOKEN.test(text), `${field}: a token reached the page: ${text}`);
        if (res.data && res.data.ok) {
            assert.equal("points" in res.data, false, `${field}: a points field reached the page`);
            assert.deepEqual(res.data.value, { x: 1, y: 2 }, field);
        } else {
            assert.ok(res.error || res.data?.error !== undefined, `${field}: neither an answer nor an error: ${text}`);
        }
        for (const run of bg.pyRuns) {
            assert.equal(run.type, "PY_RUN");
            assert.equal(run.principal, "page:9", field);
            assert.equal(run.hardened, true, field);
            for (const k of Object.keys(run)) assert.ok(!/mint|token|points/i.test(k), `${field}: PY_RUN carries ${k}`);
        }
    }
});

test("hostile guessed payload fields (cast, points, mint, token and spellings) never reach the page or the sandbox run", async () => {
    const hostile = { cast: "pt", points: { points: [[[], [1, 2]]], total: 1, cut: false }, _mintToken: true, mint: true, mintPoints: true, mintPoint: true, mintBox: true, token: true, tokens: true, doc: "x:", imageBox: { left: 0, top: 0, scale: 1 } };
    const bg = loadBackground({ config: CONFIG, local: LOCAL, onPyRun: () => ({ ok: true, value: { x: 1, y: 2 }, stdout: "" }) });
    const res = await bg.send({ type: "PYTHON_EXEC", payload: { code: "return {'x': 1, 'y': 2}", ...hostile } }, PAGE);
    const text = JSON.stringify(res);
    assert.ok(!TOKEN.test(text), `a token reached the page: ${text}`);
    assert.deepEqual(res.data.value, { x: 1, y: 2 });
    assert.equal("points" in res.data, false);
    for (const k of Object.keys(hostile)) assert.equal(k in res.data, false, `hostile payload field ${k} reached the page's answer`);
    for (const run of bg.pyRuns) {
        assert.equal(run.principal, "page:9");
        for (const k of Object.keys(hostile)) assert.equal(k in run, false, `hostile payload field ${k} landed on PY_RUN`);
        for (const k of Object.keys(run)) assert.ok(!/mint|token|points|cast|imagebox/i.test(k), `PY_RUN carries ${k}`);
    }
});

test("the page route carries no mint code: the page's files mention no point-minting symbol and PYTHON_EXEC is page-started only", () => {
    const files = ["src/sw/sw-python.ts", "src/ml/ml-python.ts", "src/injected.ts", "src/content.ts", "src/page-relay.ts", "src/bridge.ts"];
    for (const f of files) {
        const s = fs.readFileSync(path.join(ROOT, f), "utf8");
        for (const sym of ["mintPoints", "mintPoint", "mintBox", "_mintToken", "ml-points", "POINTS_NOT_JSON", "pointsLost"]) {
            assert.ok(!s.includes(sym), `${f} mentions ${sym}`);
        }
    }
    const { HANDLE_MAP, PAGE_STARTED_TYPES } = require("../src/page-relay.ts");
    assert.equal(HANDLE_MAP.PYTHON_EXEC_REQUEST?.type, "PYTHON_EXEC");
    assert.ok(PAGE_STARTED_TYPES.has("PYTHON_EXEC"));
});
