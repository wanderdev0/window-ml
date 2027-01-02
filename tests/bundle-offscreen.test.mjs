// bundle-offscreen.test.mjs — what the offscreen document's bundle may load of the service worker's code: two leaves, and nothing that starts work when it loads.
import { test } from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

// --- the offscreen document loads none of the worker's run code ---

test("the offscreen document imports only the two leaf modules of src/sw/", { timeout: 30000 }, async () => {
    const out = await build({
        entryPoints: ["src/offscreen.ts"], absWorkingDir: fileURLToPath(new URL("..", import.meta.url)), bundle: true, write: false,
        metafile: true, outdir: "x", format: "esm", platform: "node", packages: "external", logLevel: "silent",
    });
    const files = Object.keys(out.metafile.inputs);
    assert.ok(files.includes("src/python/cell-vars.ts"), "positive control: the graph is the document's own");
    // The bus opens a channel to the page when it loads, wherever there is a window: here nobody would ever use or close it.
    assert.equal(files.includes("src/bus.ts"), false, "the offscreen document loaded the page bus");
    // A worker module may start its timers and read its storage when it loads, and would do so here a second time.
    assert.deepEqual(files.filter((f) => f.startsWith("src/sw/")).sort(), ["src/sw/body-read.ts", "src/sw/ml-wire-serve.ts"],
        "a sentence or a type both sides need goes in a leaf outside src/sw/, as src/pointers/vars-said.ts does");
});
