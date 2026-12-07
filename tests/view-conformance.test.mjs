// view-conformance.test.mjs — every template the view language accepts is valid TSX (docs/spec/PROVENANCE_TEMPLATES.md,
// "The governing rule"): each accepted fixture type-checks with `tsc` against the components' declaration file, with
// `data` typed as the fixture value's `schema` shape. This is the TYPE-CHECK half; the reference-render half (the same
// tree and text under Preact) lands with the level-2 instantiation, in PR 2 of the slice.
//
// typescript 7 has no JS API, so the fixtures are written to a temporary folder and the `tsc` binary checks them in one
// run; it is the devDependency `npm run typecheck` already runs in CI.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync, rmSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const { ACCEPTED } = await import("./fixtures/view/accepted.mjs");
const { VIEW_COMPONENTS_DTS } = await import("./fixtures/view/components-dts.mjs");
const { checkTemplate } = await import("../src/view/view-compile.ts");
const { jsonShape } = await import("../src/dom/dom.ts");

const TSC = path.resolve(import.meta.dirname, "../node_modules/.bin/tsc");

/** Type-check sources with tsc, returning its diagnostics by file name (empty when all pass). */
function typecheck(files) {
    const dir = mkdtempSync(path.join(tmpdir(), "view-conformance-"));
    try {
        writeFileSync(path.join(dir, "components.d.ts"), VIEW_COMPONENTS_DTS);
        for (const [name, src] of Object.entries(files)) writeFileSync(path.join(dir, name), src);
        writeFileSync(path.join(dir, "tsconfig.json"), JSON.stringify({
            compilerOptions: { jsx: "preserve", strict: true, noEmit: true, skipLibCheck: true, types: [], lib: ["es2022"], module: "esnext", target: "es2022" },
            files: ["components.d.ts", ...Object.keys(files)],
        }));
        try {
            execFileSync(TSC, ["-p", dir, "--pretty", "false"], { encoding: "utf8", stdio: "pipe" });
            return {};
        } catch (e) {
            const out = String(e.stdout ?? "") + String(e.stderr ?? "");
            const byFile = {};
            for (const line of out.split("\n").filter(Boolean)) {
                const f = Object.keys(files).find(n => line.includes(n)) ?? "(other)";
                (byFile[f] ??= []).push(line);
            }
            return Object.keys(byFile).length ? byFile : { "(other)": [out || String(e)] };
        }
    } finally { rmSync(dir, { recursive: true, force: true }); }
}

/** One fixture as a module: the template assigned to a function typed by the fixture's data. */
const asModule = (f) => `export const view: (p: { data: ${f.type ?? jsonShape(f.value)} }) => JSX.Element = ${f.template};\n`;

// --- the accepted fixtures are valid TSX ---

test("every accepted fixture is accepted by the level-1 check AND type-checks as TSX against the components", () => {
    const files = {};
    ACCEPTED.forEach((f, i) => {
        assert.deepEqual(checkTemplate(f.template).errors, [], `${f.name}: the check must accept it`);
        files[`f${i}.tsx`] = asModule(f);
    });
    const diags = typecheck(files);
    const named = Object.fromEntries(Object.entries(diags).map(([k, v]) => [ACCEPTED[Number(k.slice(1, -4))]?.name ?? k, v]));
    assert.deepEqual(named, {}, "tsc diagnostics, by fixture");
});

// --- the harness can fail ---

test("the conformance harness reports a template that is not valid TSX for its data (it can fail)", () => {
    // A slot drawing an object is a type error against `Cells`: the declaration file, not the harness, is what passes.
    const bad = { name: "object in a slot", template: "({ data }) => <Text>{data.o}</Text>", value: { o: { a: 1 } } };
    const diags = typecheck({ "bad.tsx": asModule(bad) });
    assert.ok(diags["bad.tsx"]?.length, `tsc must reject it, got ${JSON.stringify(diags)}`);
});

// --- what erasing a `!` means is what tsc emits (Shane's decision, 2026-12-07) ---

test("tsc erases a ! inside an optional chain without ending it, and parentheses end it: the check reads both so", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "view-nonnull-"));
    try {
        const rows = [
            ["data?.a!.b", "data?.a.b"],
            ["data.x?.y!.z", "data.x?.y.z"],
            ["(data?.a)!.b", "(data?.a).b"],
            ["(data?.a!).b", "(data?.a).b"],
            ["data.items.map!((i: any) => i)", "data.items.map((i) => i)"],
        ];
        writeFileSync(path.join(dir, "n.ts"), "declare const data: any;\n" + rows.map(([src], i) => `export const v${i} = ${src};\n`).join(""));
        execFileSync(TSC, [path.join(dir, "n.ts"), "--target", "es2022", "--module", "es2022", "--outDir", dir], { encoding: "utf8", stdio: "pipe", cwd: dir });
        const out = readFileSync(path.join(dir, "n.js"), "utf8");
        rows.forEach(([src, emitted], i) => assert.ok(out.includes(`v${i} = ${emitted};`), `tsc emits ${src} as ${emitted}; got ${out}`));
    } finally { rmSync(dir, { recursive: true, force: true }); }
    // the check agrees: a ! alone keeps the chain optional; parentheses between links end it, so they are refused
    assert.deepEqual(checkTemplate("({ data }) => <Text>{data?.a!.b}</Text>").errors, []);
    assert.equal(checkTemplate("({ data }) => <Text>{data?.a!.b}</Text>").chains[0].chain.text, "data?.a.b");
    for (const src of ["(data?.a)!.b", "(data?.a!).b"])
        assert.equal(checkTemplate(`({ data }) => <Text>{${src}}</Text>`).errors[0]?.construct, "paren-ends-optional", src);
});
