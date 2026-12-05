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
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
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
