// Which bundle holds the parser: the CodeMirror and Lezer packages live in dist/cm-editor.js, which the sidebar fetches on demand,
// and in no other UI bundle. chat.js and sidebar-app.js reach the highlighter and the declared-name reader through the factory
// that bundle defines on load (code-editor-api.ts), never by an import, or the page would carry a second copy of @lezer/common.
import { test } from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";

/** Bundle one entry as build.mjs does for a UI page and return, per package under node_modules, the bytes it put in the output. */
async function packages(entry) {
    const r = await build({ entryPoints: [entry], bundle: true, minify: true, format: "iife", jsx: "automatic", jsxImportSource: "preact", metafile: true, write: false, logLevel: "silent", loader: { ".css": "text", ".svg": "text", ".png": "dataurl" } });
    const out = Object.values(r.metafile.outputs)[0];
    const by = {};
    const ownFiles = [];
    for (const [f, v] of Object.entries(out.inputs)) {
        if (!f.includes("node_modules/")) { ownFiles.push(f); continue; }
        const rest = f.split("node_modules/").pop().split("/");
        const name = rest.slice(0, rest[0].startsWith("@") ? 2 : 1).join("/");
        by[name] = (by[name] ?? 0) + v.bytesInOutput;
    }
    // The copies of one package: each distinct node_modules directory it was read from.
    const copies = (name) => new Set(Object.keys(out.inputs).filter((f) => f.includes(`node_modules/${name}/`)).map((f) => f.slice(0, f.indexOf(`node_modules/${name}/`)))).size;
    return { by, ownFiles, copies };
}

// --- the page bundles carry no parser ---

for (const [name, entry] of [["chat.js", "src/chat-ext.tsx"], ["sidebar-app.js", "src/sidebar/app.tsx"]]) {
    test(`${name} holds no @lezer or @codemirror bytes, and none of the highlighter's own files`, async () => {
        const { by, ownFiles } = await packages(entry);
        const held = Object.entries(by).filter(([k]) => /^@(lezer|codemirror)\//.test(k)).map(([k, v]) => `${k}: ${v}`);
        assert.deepEqual(held, [], "a static import of js-syntax or hljs-tags brought the parser into this page");
        assert.deepEqual(ownFiles.filter((f) => /code\/(js-syntax|hljs-tags)|cm-editor/.test(f)), []);
    });
}

test("cm-editor.js holds the parser, once: one copy of @lezer/common, and the highlighter's own file", async () => {
    const { by, ownFiles, copies } = await packages("src/sidebar/cm-editor.ts");
    assert.ok(by["@lezer/javascript"] > 0 && by["@lezer/highlight"] > 0 && by["@codemirror/lang-javascript"] > 0);
    assert.equal(copies("@lezer/common"), 1);
    assert.ok(ownFiles.some((f) => /code\/js-syntax/.test(f)), "highlightJs and declaredNames are in this bundle");
});
