// scripts/check-mobile-types.mjs — which of the phone compiler's errors fail CI.
//
// The judging is pure (the compiler's output and how it ended in, a verdict out), so no test runs a compiler. The
// lines are in the shape `tsc --pretty false` prints from mobile/.
import { test } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { judge } from "../scripts/check-mobile-types.mjs";

const dirs = { root: path.resolve("/repo"), mobile: path.resolve("/repo/mobile") };
const ran = (stdout, status = stdout ? 2 : 0, extra = {}) => judge({ stdout, status, signal: null, ...extra }, dirs);

const SWITCH = "src/screens/SettingsScreen.tsx(96,26): error TS2304: Cannot find name 'Switch'.\n";
const SHARED = "../src/sidebar/ui-kit.tsx(12,3): error TS2322: Type 'A' is not assignable to type 'B'.\n  Property 'x' is missing.\n";

// --- which file an error is in ---

test("a mobile/ screen naming Switch without its import fails, and is named from the root", () => {
    const got = ran(SWITCH);
    assert.equal(got.ok, false);
    assert.deepEqual(got.mobileErrors, ["mobile/src/screens/SettingsScreen.tsx(96,26): error TS2304: Cannot find name 'Switch'."]);
});

test("an error only in a root src/ file passes and is counted, its continuation lines with it", () => {
    const got = ran(SHARED + SHARED);
    assert.equal(got.ok, true);
    assert.deepEqual([got.shared, got.sharedFiles, got.mobileErrors], [2, 1, []]);
});

test("a root src/ file whose name starts with mobile is not under mobile/", () => {
    const got = ran("../src/mobile-x.ts(1,1): error TS2304: Cannot find name 'y'.\n");
    assert.deepEqual([got.ok, got.shared], [true, 1]);
});

test("an error inside either node_modules is counted apart and does not fail", () => {
    const got = ran("node_modules/a/i.d.ts(1,1): error TS2304: Cannot find name 'y'.\n"
        + "../node_modules/b/i.d.ts(1,1): error TS2304: Cannot find name 'z'.\n");
    assert.deepEqual([got.ok, got.deps, got.shared, got.mobileErrors], [true, 2, 0, []]);
});

test("a mix of shared and mobile/ errors fails and names only the mobile/ one", () => {
    const got = ran(SHARED + SWITCH + "  Did you mean 'switch'?\n" + SHARED);
    assert.equal(got.ok, false);
    assert.equal(got.mobileErrors.length, 1);
    assert.match(got.mobileErrors[0], /^mobile\/src\/screens\/SettingsScreen\.tsx.*\n {2}Did you mean 'switch'\?$/);
    assert.equal(got.shared, 2);
});

// --- a run with no readable result ---

test("a clean run, exit 0 and no output, passes", () => {
    assert.equal(ran("").ok, true);
});

test("a nonzero exit that printed no error fails", () => {
    assert.equal(ran("", 1).ok, false);
});

test("an exit 0 that printed errors fails", () => {
    assert.equal(ran(SHARED, 0).ok, false);
});

test("an error without a file fails", () => {
    assert.equal(ran("error TS5058: The specified path does not exist: 'x'.\n").ok, false);
});

test("output cut off in the middle fails, with or without a final newline", () => {
    assert.equal(ran(SHARED + "../src/util.ts(3,1): error TS2322: Type").ok, false);
    assert.equal(ran(SHARED + "../src/util.ts(3,1): err\n").ok, false);
    assert.equal(ran(SHARED + "../src/ut\n").ok, false);
    assert.equal(ran("  Property 'x' is missing.\n" + SHARED).ok, false);
});

test("a compiler killed by a signal or never started fails", () => {
    assert.equal(ran(SHARED, null, { signal: "SIGKILL" }).ok, false);
    assert.equal(ran("", null, { error: new Error("spawnSync node ENOENT") }).ok, false);
});
