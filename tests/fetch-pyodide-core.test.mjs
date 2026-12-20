// fetch-pyodide-core.test.mjs — `npm run fetch-pyodide` keeps a shared pyodide-core link that holds the pin, replaces one that does not with a clone-local folder without touching its target, and fetches in place otherwise.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { decideCore, inspectCore, installCore } from "../scripts/fetch-pyodide-core.mjs";

const PIN = "a".repeat(64);
const OTHER = "b".repeat(64);

// --- decideCore: every state pyodide-core can be in, against the pin ---

const rows = [
    ["absent", { kind: "absent" }, PIN, "fetch"],
    ["a real folder holding the pin", { kind: "dir", pin: PIN }, PIN, "fetch"],
    ["a real folder holding another core", { kind: "dir", pin: OTHER }, PIN, "fetch"],
    ["a real folder with no .pin", { kind: "dir", pin: null }, PIN, "fetch"],
    ["a link whose target holds the pin", { kind: "link", target: "/shared", targetExists: true, pin: PIN }, PIN, "keep"],
    ["a link whose target holds another core", { kind: "link", target: "/shared", targetExists: true, pin: OTHER }, PIN, "unlink"],
    ["a link whose target has no .pin", { kind: "link", target: "/shared", targetExists: true, pin: null }, PIN, "unlink"],
    ["a dangling link", { kind: "link", target: "/gone", targetExists: false, pin: null }, PIN, "unlink"],
    ["a link while no sha256 is pinned (--core)", { kind: "link", target: "/shared", targetExists: true, pin: PIN }, undefined, "unlink"],
];
for (const [name, state, pinned, action] of rows) {
    test(`decideCore: ${name} -> ${action}`, () => {
        const d = decideCore(state, pinned);
        assert.equal(d.action, action);
        if (state.kind === "link") assert.ok(d.why && d.why.includes(state.target), `a link's decision says why, naming the target: ${d.why}`);
        else assert.equal(d.why, null);
    });
}

// --- installCore on a real directory tree, with the download and the unpack injected ---

const TARBALL = Buffer.from("this clone's core\n");
const TARBALL_SHA = crypto.createHash("sha256").update(TARBALL).digest("hex");

/** A fresh tree: `clone/` (where pyodide-core goes) and `shared/` (a core other clones link to). */
function tree() {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "fetch-pyodide-core-"));
    fs.mkdirSync(path.join(root, "clone"));
    return { root, core: path.join(root, "clone", "pyodide-core"), shared: path.join(root, "shared") };
}

/** Makes `dir` a core folder holding `pyodide.mjs` and, unless `sha` is null, a `.pin` naming it. */
function makeCore(dir, sha, body = "the shared core\n") {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "pyodide.mjs"), body);
    if (sha) fs.writeFileSync(path.join(dir, ".pin"), `pyodide-restricted-old ${sha}\n`);
}

/** Every file under `dir` as "name content", sorted: what "untouched" compares. */
function snapshot(dir) {
    return fs.readdirSync(dir).sort().map((f) => `${f} ${fs.readFileSync(path.join(dir, f), "utf8")}`);
}

/** installCore with a counting fake download and an unpack that writes the tarball's bytes as pyodide.mjs. An explicit `undefined` pin stays undefined (no default fills it in). */
async function run(core, ...rest) {
    const pinnedSha = rest.length > 0 ? rest[0] : TARBALL_SHA, bytes = rest[1] ?? TARBALL;
    const calls = { obtain: 0 }, lines = [];
    const decision = await installCore(core, {
        name: "pyodide-restricted-new",
        pinnedSha,
        obtain: async () => { calls.obtain++; return bytes; },
        unpack: async (buf, dir) => fs.writeFileSync(path.join(dir, "pyodide.mjs"), buf),
        log: (l) => lines.push(l),
    });
    return { decision, calls, lines };
}

/** Asserts `core` is now a real folder holding this clone's core and its `.pin`. */
function assertLocalCore(core) {
    assert.equal(fs.lstatSync(core).isSymbolicLink(), false, "pyodide-core is a real folder");
    assert.equal(fs.readFileSync(path.join(core, "pyodide.mjs"), "utf8"), TARBALL.toString());
    assert.equal(fs.readFileSync(path.join(core, ".pin"), "utf8"), `pyodide-restricted-new ${TARBALL_SHA}\n`);
}

test("installCore: a link whose target holds the pin is kept, nothing downloaded, the target unchanged", async () => {
    const t = tree();
    try {
        makeCore(t.shared, TARBALL_SHA);
        fs.symlinkSync(t.shared, t.core);
        const before = snapshot(t.shared);
        const { decision, calls, lines } = await run(t.core);
        assert.equal(decision.action, "keep");
        assert.equal(calls.obtain, 0);
        assert.equal(fs.lstatSync(t.core).isSymbolicLink(), true, "still a link");
        assert.equal(fs.readlinkSync(t.core), t.shared);
        assert.deepEqual(snapshot(t.shared), before);
        assert.equal(lines.length, 1);
    } finally { fs.rmSync(t.root, { recursive: true, force: true }); }
});

test("installCore: a link whose target holds another core becomes a clone-local folder, the target read back unchanged", async () => {
    const t = tree();
    try {
        makeCore(t.shared, OTHER);
        fs.symlinkSync(t.shared, t.core);
        const before = snapshot(t.shared);
        const { decision, calls, lines } = await run(t.core);
        assert.equal(decision.action, "unlink");
        assert.equal(calls.obtain, 1);
        assertLocalCore(t.core);
        assert.deepEqual(snapshot(t.shared), before, "the shared core is untouched");
        assert.ok(lines.some((l) => l.includes("replaced it with this clone's own folder") && l.includes(OTHER.slice(0, 12))), lines.join("\n"));
    } finally { fs.rmSync(t.root, { recursive: true, force: true }); }
});

test("installCore: a link whose target has no .pin becomes a clone-local folder, the target unchanged", async () => {
    const t = tree();
    try {
        makeCore(t.shared, null);
        fs.symlinkSync(t.shared, t.core);
        const before = snapshot(t.shared);
        const { decision, lines } = await run(t.core);
        assert.equal(decision.action, "unlink");
        assertLocalCore(t.core);
        assert.deepEqual(snapshot(t.shared), before);
        assert.equal(fs.existsSync(path.join(t.shared, ".pin")), false, "no .pin was written into the target");
        assert.ok(lines.some((l) => l.includes("no .pin")), lines.join("\n"));
    } finally { fs.rmSync(t.root, { recursive: true, force: true }); }
});

test("installCore: a dangling link becomes a clone-local folder, and nothing is created at its target", async () => {
    const t = tree();
    try {
        fs.symlinkSync(t.shared, t.core);
        const { decision, lines } = await run(t.core);
        assert.equal(decision.action, "unlink");
        assertLocalCore(t.core);
        assert.equal(fs.existsSync(t.shared), false);
        assert.ok(lines.some((l) => l.includes("does not exist")), lines.join("\n"));
    } finally { fs.rmSync(t.root, { recursive: true, force: true }); }
});

test("installCore: a relative link is resolved against its own folder, so a matching one is kept", async () => {
    const t = tree();
    try {
        makeCore(t.shared, TARBALL_SHA);
        fs.symlinkSync(path.join("..", "shared"), t.core);
        assert.deepEqual(await inspectCore(t.core), { kind: "link", target: t.shared, targetExists: true, pin: TARBALL_SHA });
        assert.equal((await run(t.core)).decision.action, "keep");
    } finally { fs.rmSync(t.root, { recursive: true, force: true }); }
});

test("installCore: a tarball whose sha256 is not the pin throws before the link is touched", async () => {
    const t = tree();
    try {
        makeCore(t.shared, OTHER);
        fs.symlinkSync(t.shared, t.core);
        const before = snapshot(t.shared);
        await assert.rejects(run(t.core, TARBALL_SHA, Buffer.from("something else")), /≠ pinned/);
        assert.equal(fs.lstatSync(t.core).isSymbolicLink(), true, "the link is still there");
        assert.deepEqual(snapshot(t.shared), before);
    } finally { fs.rmSync(t.root, { recursive: true, force: true }); }
});

test("installCore: a real folder holding the pin is refetched in place, as before", async () => {
    const t = tree();
    try {
        makeCore(t.core, TARBALL_SHA, "stale bytes\n");
        fs.writeFileSync(path.join(t.core, "leftover.txt"), "from an older core\n");
        const { decision, calls, lines } = await run(t.core);
        assert.equal(decision.action, "fetch");
        assert.equal(calls.obtain, 1);
        assertLocalCore(t.core);
        assert.equal(fs.existsSync(path.join(t.core, "leftover.txt")), false, "the folder was emptied first");
        assert.equal(lines.length, 1, "only the Core line: nothing to explain");
    } finally { fs.rmSync(t.root, { recursive: true, force: true }); }
});

test("installCore: a real folder holding another core is refetched in place", async () => {
    const t = tree();
    try {
        makeCore(t.core, OTHER);
        const { decision } = await run(t.core);
        assert.equal(decision.action, "fetch");
        assertLocalCore(t.core);
    } finally { fs.rmSync(t.root, { recursive: true, force: true }); }
});

test("installCore: an absent pyodide-core is fetched", async () => {
    const t = tree();
    try {
        const { decision, calls } = await run(t.core);
        assert.equal(decision.action, "fetch");
        assert.equal(calls.obtain, 1);
        assertLocalCore(t.core);
    } finally { fs.rmSync(t.root, { recursive: true, force: true }); }
});

// --- installCore with no sha256 pinned (--core): the bytes are unchecked, `.pin` records the computed sha ---

/** Asserts a no-pin install left this clone's core, with `.pin` naming the sha256 of the bytes it was given. */
function assertNoPinInstall(core, decision, calls, expectedAction) {
    assert.equal(decision.action, expectedAction);
    assert.equal(calls.obtain, 1);
    assertLocalCore(core);
}

test("installCore: no pinned sha256, a real folder is refetched and .pin records the sha256 of the given bytes", async () => {
    const t = tree();
    try {
        makeCore(t.core, OTHER, "stale bytes\n");
        const { decision, calls } = await run(t.core, undefined);
        assertNoPinInstall(t.core, decision, calls, "fetch");
        assert.equal(fs.readFileSync(path.join(t.core, ".pin"), "utf8"), `pyodide-restricted-new ${TARBALL_SHA}\n`);
    } finally { fs.rmSync(t.root, { recursive: true, force: true }); }
});

test("installCore: no pinned sha256, an absent pyodide-core is fetched and .pin records the sha256 of the given bytes", async () => {
    const t = tree();
    try {
        const { decision, calls } = await run(t.core, undefined);
        assertNoPinInstall(t.core, decision, calls, "fetch");
        assert.equal(fs.readFileSync(path.join(t.core, ".pin"), "utf8"), `pyodide-restricted-new ${TARBALL_SHA}\n`);
    } finally { fs.rmSync(t.root, { recursive: true, force: true }); }
});

test("installCore: no pinned sha256, a link is replaced by a clone-local folder, the target unchanged, .pin records the sha256", async () => {
    const t = tree();
    try {
        makeCore(t.shared, TARBALL_SHA);
        fs.symlinkSync(t.shared, t.core);
        const before = snapshot(t.shared);
        const { decision, calls } = await run(t.core, undefined);
        assertNoPinInstall(t.core, decision, calls, "unlink");
        assert.equal(fs.readFileSync(path.join(t.core, ".pin"), "utf8"), `pyodide-restricted-new ${TARBALL_SHA}\n`);
        assert.deepEqual(snapshot(t.shared), before, "the shared core is untouched");
    } finally { fs.rmSync(t.root, { recursive: true, force: true }); }
});

// --- inspectCore and decideCore on odd link targets and malformed .pin files ---

/** What `inspectCore` and `decideCore(…, PIN)` say about `core`. */
async function inspectAndDecide(core) {
    const state = await inspectCore(core);
    return { state, decision: decideCore(state, PIN) };
}

test("inspectCore: a link to a file has no pin and is unlinked", async () => {
    const t = tree();
    try {
        fs.writeFileSync(t.shared, "not a folder\n");
        fs.symlinkSync(t.shared, t.core);
        const { state, decision } = await inspectAndDecide(t.core);
        assert.deepEqual(state, { kind: "link", target: t.shared, targetExists: true, pin: null });
        assert.equal(decision.action, "unlink");
        assert.equal(fs.readFileSync(t.shared, "utf8"), "not a folder\n");
    } finally { fs.rmSync(t.root, { recursive: true, force: true }); }
});

test("inspectCore: a link to a link to a core on the pin is kept", async () => {
    const t = tree();
    try {
        makeCore(t.shared, PIN);
        const hop = path.join(t.root, "hop");
        fs.symlinkSync(t.shared, hop);
        fs.symlinkSync(hop, t.core);
        const { state, decision } = await inspectAndDecide(t.core);
        assert.deepEqual(state, { kind: "link", target: hop, targetExists: true, pin: PIN });
        assert.equal(decision.action, "keep");
    } finally { fs.rmSync(t.root, { recursive: true, force: true }); }
});

for (const [name, content] of [["garbage", "garbage\n"], ["two spaces", `pyodide-restricted-old  ${PIN}\n`]]) {
    test(`inspectCore: a .pin of ${name} reads as no pin, on a link and a real folder, and a link is unlinked`, async () => {
        const t = tree();
        try {
            makeCore(t.shared, null);
            fs.writeFileSync(path.join(t.shared, ".pin"), content);
            fs.symlinkSync(t.shared, t.core);
            const { state, decision } = await inspectAndDecide(t.core);
            assert.equal(state.kind, "link");
            assert.equal(state.pin, null);
            assert.equal(decision.action, "unlink");
            const real = path.join(t.root, "clone", "real-core");
            makeCore(real, null);
            fs.writeFileSync(path.join(real, ".pin"), content);
            assert.deepEqual(await inspectCore(real), { kind: "dir", pin: null });
        } finally { fs.rmSync(t.root, { recursive: true, force: true }); }
    });
}

test("inspectCore: a self-loop link has no existing target and is unlinked", async () => {
    const t = tree();
    try {
        fs.symlinkSync(t.core, t.core);
        const { state, decision } = await inspectAndDecide(t.core);
        assert.equal(state.kind, "link");
        assert.equal(state.targetExists, false);
        assert.equal(state.pin, null);
        assert.equal(decision.action, "unlink");
    } finally { fs.rmSync(t.root, { recursive: true, force: true }); }
});

test("inspectCore: a .pin that is a directory throws EISDIR and nothing on disk changes", async () => {
    const t = tree();
    try {
        makeCore(t.core, null);
        fs.mkdirSync(path.join(t.core, ".pin"));
        await assert.rejects(inspectCore(t.core), { code: "EISDIR" });
        await assert.rejects(run(t.core), { code: "EISDIR" });
        assert.equal(fs.lstatSync(path.join(t.core, ".pin")).isDirectory(), true);
        assert.equal(fs.readFileSync(path.join(t.core, "pyodide.mjs"), "utf8"), "the shared core\n");
    } finally { fs.rmSync(t.root, { recursive: true, force: true }); }
});
