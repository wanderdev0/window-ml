// hud-draft-bundles.test.mjs — the HUD composer's draft store stays out of what runs in a PAGE.
//
// The content script and the shell (`sidebar-shell`) run in the page's own process; the composer, `drafts.ts` and its
// localStorage keys (`wml-draft:`) and IndexedDB (`ml-drafts`) are the sidebar app's, in the extension's frame. A page-side
// bundle that held them would put a draft's storage names (and, with an import slip, the store's code) on the page's side.
//
// Reads the BUILT bundles, so a stale `dist/` would describe the previous build: refused with the fix, and skipped when
// `dist/` was never built (the same stance as the other tests that read it, scripts/check-dist-fresh.mjs).
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { staleBundles } from "../scripts/check-dist-fresh.mjs";

const dist = (f) => new URL(`../dist/${f}`, import.meta.url);
const built = fs.existsSync(dist("content.js")) && fs.existsSync(dist("sidebar-shell.js")) && fs.existsSync(dist("sidebar-app.js"));
const skip = built ? false : "no dist/ — run `node build.mjs` to enable";
const read = (f) => fs.readFileSync(dist(f), "utf8");

// --- the page-side bundles hold no draft store ---

test("dist/ is not older than src/, so the rows below describe this source", { skip }, () => {
    const stale = staleBundles(["dist"]);
    if (process.env.E2E_STALE_OK || process.env.E2E_DIST) return;
    assert.deepEqual(stale.map((b) => `${b.dir}: ${b.reason}. Fix: ${b.cmd}`), []);
});

test("the content script and the shell bundle name neither the draft keys nor the draft database", { skip }, () => {
    // Positive controls first: the names are what the app bundle does carry, so an absence below is not a pattern that matches nothing.
    const app = read("sidebar-app.js");
    assert.ok(app.includes("wml-draft"), "the app bundle does not carry the draft key prefix: the pattern is stale");
    assert.ok(app.includes("ml-drafts"), "the app bundle does not carry the draft database name: the pattern is stale");
    assert.ok(read("background.js").includes("HUD_DRAFT_KEY"), "dist/ was built before the HUD_DRAFT_KEY handler");
    for (const f of ["content.js", "sidebar-shell.js"]) {
        const src = read(f);
        assert.ok(src.length > 1000, `${f} is empty or truncated`);
        for (const name of ["wml-draft", "ml-drafts", "wml-sending", "hud:new:", "hud:run:"]) assert.ok(!src.includes(name), `${f} contains "${name}"`);
    }
});
